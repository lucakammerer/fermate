import { type Course, examStart } from "./course"
import type { CardRow } from "./types"
import { type CardState, State, retrievability } from "./schedule"

export interface CardRef {
  key: string
  course?: string
}

export interface DayCount {
  day: string
  count: number
}

export interface CourseStats {
  id: string
  title: string
  exam?: string
  examMode: boolean
  daysLeft?: number
  total: number
  new: number
  due: number
  readiness: number | null
}

export interface Stats {
  queue?: number
  newToday?: number
  total: number
  new: number
  due: number
  reviewsToday: number
  streak: number
  retention: number | null
  heatmap: DayCount[]
  forecast: DayCount[]
  courses: CourseStats[]
}

export interface PlanCourse {
  id: string
  title: string
  exam?: string
  daysLeft?: number
  newRemaining: number
  newPerDay: number
}

export interface PlanDay {
  day: string
  items: { course: string; title: string; reviews: number; new: number }[]
}

const DAY = 86_400_000
export const DEFAULT_NEW_PER_DAY = 20

export function dayKey(d: Date | number): string {
  const x = new Date(d)
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

export function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)
}

export function daysUntil(exam: string, now: Date): number {
  return Math.round((examStart(exam).getTime() - startOfDay(now).getTime()) / DAY)
}

export function isDue(s: CardState | undefined, now: Date): boolean {
  return !!s && s.card.state !== State.New && s.card.due.getTime() < endOfDay(now).getTime()
}

export function newIntroducedToday(cards: CardRef[], states: Map<string, CardState>, now: Date, course?: string): number {
  const start = startOfDay(now).getTime()
  let n = 0
  for (const c of cards) {
    if (course !== undefined && c.course !== course) continue
    const first = states.get(c.key)?.history[0]
    if (first && first.ts >= start) n++
  }
  return n
}

export function newPerDay(course: Course | undefined, newRemaining: number, now: Date): number {
  const base = course?.newPerDay ?? DEFAULT_NEW_PER_DAY
  if (course?.exam && course.examMode) {
    const left = daysUntil(course.exam, now)
    if (left > 0) return Math.max(base, Math.ceil(newRemaining / Math.max(1, left - 2)))
  }
  return base
}

function readiness(cards: CardRef[], states: Map<string, CardState>, exam: string | undefined, now: Date): number | null {
  if (!cards.length) return null
  const at = exam ? examStart(exam) : now
  const target = at.getTime() < now.getTime() ? now : at
  let sum = 0
  for (const c of cards) sum += retrievability(states.get(c.key)?.card, target)
  return sum / cards.length
}

export function computeStats(cards: CardRef[], states: Map<string, CardState>, courses: Course[], now: Date): Stats {
  const today = dayKey(now)
  const counts = new Map<string, number>()
  let passed = 0
  let graded = 0
  const since = now.getTime() - 30 * DAY
  for (const s of states.values()) {
    for (const h of s.history) {
      const k = dayKey(h.ts)
      counts.set(k, (counts.get(k) ?? 0) + 1)
      if (h.ts >= since && h.before === State.Review) {
        graded++
        if (h.rating > 1) passed++
      }
    }
  }
  const heatmap: DayCount[] = []
  for (let i = 364; i >= 0; i--) {
    const day = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i))
    heatmap.push({ day, count: counts.get(day) ?? 0 })
  }
  let streak = 0
  for (let i = heatmap.length - 1; i >= 0; i--) {
    if (heatmap[i].count > 0) streak++
    else if (i !== heatmap.length - 1) break
  }

  const forecast: DayCount[] = Array.from({ length: 30 }, (_, i) => ({
    day: dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + i)),
    count: 0,
  }))
  const base = startOfDay(now).getTime()
  for (const c of cards) {
    const s = states.get(c.key)
    if (!s || s.card.state === State.New) continue
    const idx = Math.max(0, Math.floor((s.card.due.getTime() - base) / DAY))
    if (idx < forecast.length) forecast[idx].count++
  }

  const courseStats = courses.map((course) => {
    const mine = cards.filter((c) => c.course === course.id)
    const fresh = mine.filter((c) => !states.has(c.key)).length
    return {
      id: course.id,
      title: course.title,
      exam: course.exam,
      examMode: course.examMode,
      daysLeft: course.exam ? daysUntil(course.exam, now) : undefined,
      total: mine.length,
      new: fresh,
      due: mine.filter((c) => isDue(states.get(c.key), now)).length,
      readiness: readiness(mine, states, course.exam, now),
    }
  })

  return {
    total: cards.length,
    new: cards.filter((c) => !states.has(c.key)).length,
    due: cards.filter((c) => isDue(states.get(c.key), now)).length,
    reviewsToday: counts.get(today) ?? 0,
    streak,
    retention: graded ? passed / graded : null,
    heatmap,
    forecast,
    courses: courseStats,
  }
}

export function studyPlan(cards: CardRef[], states: Map<string, CardState>, courses: Course[], now: Date, horizon = 14) {
  const planCourses: PlanCourse[] = courses.map((c) => {
    const remaining = cards.filter((x) => x.course === c.id && !states.has(x.key)).length
    return {
      id: c.id,
      title: c.title,
      exam: c.exam,
      daysLeft: c.exam ? daysUntil(c.exam, now) : undefined,
      newRemaining: remaining,
      newPerDay: Math.min(remaining, newPerDay(c, remaining, now)),
    }
  })
  const base = startOfDay(now).getTime()
  const days: PlanDay[] = []
  const left = new Map(planCourses.map((c) => [c.id, c.newRemaining]))
  for (let i = 0; i < horizon; i++) {
    const day = dayKey(base + i * DAY + DAY / 2)
    const items = planCourses
      .filter((c) => c.daysLeft === undefined || c.daysLeft > i)
      .map((c) => {
        let reviews = 0
        for (const x of cards) {
          if (x.course !== c.id) continue
          const s = states.get(x.key)
          if (!s || s.card.state === State.New) continue
          const idx = Math.max(0, Math.floor((s.card.due.getTime() - base) / DAY))
          if (idx === i) reviews++
        }
        const fresh = Math.min(left.get(c.id) ?? 0, c.newPerDay - (i === 0 ? newIntroducedToday(cards, states, now, c.id) : 0))
        left.set(c.id, (left.get(c.id) ?? 0) - Math.max(0, fresh))
        return { course: c.id, title: c.title, reviews, new: Math.max(0, fresh) }
      })
      .filter((x) => x.reviews || x.new)
    days.push({ day, items })
  }
  return { courses: planCourses, days }
}

export function inCourse(c: CardRef, course?: string): boolean {
  if (course === undefined) return true
  return c.course === course || (!!c.course && c.course.startsWith(`${course}/`))
}

export function dueQueue<T extends CardRow>(all: T[], states: Map<string, CardState>, courses: Course[], now: Date, course?: string): T[] {
  const end = endOfDay(now).getTime()
  const overdue: T[] = []
  const later: T[] = []
  const fresh = new Map<string, T[]>()
  for (const c of all) {
    if (!inCourse(c, course)) continue
    const s = states.get(c.key)
    if (!s) {
      const k = c.course ?? ""
      fresh.set(k, [...(fresh.get(k) ?? []), c])
    } else if (s.card.state !== State.New) {
      const t = s.card.due.getTime()
      if (t <= now.getTime()) overdue.push(c)
      else if (t < end) later.push(c)
    }
  }
  const byDue = (a: T, b: T) => states.get(a.key)!.card.due.getTime() - states.get(b.key)!.card.due.getTime()
  overdue.sort(byDue)
  later.sort(byDue)
  const news: T[] = []
  for (const [k, list] of fresh) {
    const c = courses.find((x) => x.id === k)
    const allowed = newPerDay(c, list.length, now) - newIntroducedToday(all, states, now, k || undefined)
    news.push(...list.slice(0, Math.max(0, allowed)))
  }
  return [...overdue, ...news, ...later]
}
