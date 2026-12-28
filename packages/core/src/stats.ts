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
  /** What a review of the course would show today: what is due and the new ones. */
  queue?: number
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
  /** Cards without a course come last, with an empty id and title. */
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

const dayAfter = (now: Date, days: number) => dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days))

/** Overdue cards count for today. */
function dueByDay(cards: CardRef[], states: Map<string, CardState>, now: Date): Map<string, number> {
  const counts = new Map<string, number>()
  for (const c of cards) {
    const s = states.get(c.key)
    if (!s) continue
    const day = dayKey(Math.max(s.card.due.getTime(), now.getTime()))
    counts.set(day, (counts.get(day) ?? 0) + 1)
  }
  return counts
}

export function newIntroducedToday(cards: CardRef[], states: Map<string, CardState>, now: Date, course?: string): number {
  const start = startOfDay(now).getTime()
  const end = endOfDay(now).getTime()
  let n = 0
  for (const c of cards) {
    if (course !== undefined && (c.course ?? "") !== course) continue
    const first = states.get(c.key)?.history[0]
    // A clock that was years ahead does not count until then.
    if (first && first.ts >= start && first.ts < end) n++
  }
  return n
}

/** `newToday` are the cards that were new when the day began. */
export function newPerDay(course: Course | undefined, newToday: number, now: Date): number {
  const base = Math.max(0, Math.floor(course?.newPerDay ?? DEFAULT_NEW_PER_DAY))
  if (course?.exam && course.examMode) {
    const left = daysUntil(course.exam, now)
    if (left > 0) return Math.max(base, Math.ceil(newToday / Math.max(1, left - 2)))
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
  const heatmap: DayCount[] = Array.from({ length: 365 }, (_, i) => dayAfter(now, i - 364)).map((day) => ({ day, count: counts.get(day) ?? 0 }))
  const lastDay = counts.has(today) ? 0 : 1
  let streak = 0
  while (counts.has(dayAfter(now, -lastDay - streak))) streak++

  const due = dueByDay(cards, states, now)
  const forecast: DayCount[] = Array.from({ length: 30 }, (_, i) => dayAfter(now, i)).map((day) => ({ day, count: due.get(day) ?? 0 }))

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
      due: dueByDay(mine, states, now).get(today) ?? 0,
      readiness: readiness(mine, states, course.exam, now),
    }
  })

  return {
    total: cards.length,
    new: cards.filter((c) => !states.has(c.key)).length,
    due: due.get(today) ?? 0,
    reviewsToday: counts.get(today) ?? 0,
    streak,
    retention: graded ? passed / graded : null,
    heatmap,
    forecast,
    courses: courseStats,
  }
}

/** What to study on each of the next `horizon` days. Today it is what the queue has. A course ends the day before its exam, and what is still due after the exam is planned from then on. */
export function studyPlan(cards: CardRef[], states: Map<string, CardState>, courses: Course[], now: Date, horizon = 14) {
  const planOf = (mine: CardRef[], id: string, title: string, c?: Course) => {
    const newRemaining = mine.filter((x) => !states.has(x.key)).length
    const introduced = newIntroducedToday(cards, states, now, id)
    const daysLeft = c?.exam ? daysUntil(c.exam, now) : undefined
    return { id, title, daysLeft, due: dueByDay(mine, states, now), newRemaining, left: newRemaining, perDay: newPerDay(c, newRemaining + introduced, now), introduced }
  }
  const planned = courses.map((c) => planOf(cards.filter((x) => x.course === c.id), c.id, c.title, c))
  const rest = planOf(cards.filter((x) => x.course === undefined), "", "")
  const days: PlanDay[] = Array.from({ length: horizon }, (_, i) => {
    const day = dayAfter(now, i)
    const items = [...planned, rest]
      .filter(({ daysLeft = 0 }) => daysLeft <= 0 || daysLeft > i)
      .map((p) => {
        const fresh = Math.min(p.left, Math.max(0, p.perDay - (i === 0 ? p.introduced : 0)))
        p.left -= fresh
        return { course: p.id, title: p.title, reviews: p.due.get(day) ?? 0, new: fresh }
      })
      .filter((x) => x.reviews || x.new)
    return { day, items }
  })
  const plans = planned.map((p, i): PlanCourse => ({ id: p.id, title: p.title, exam: courses[i].exam, daysLeft: p.daysLeft, newRemaining: p.newRemaining, newPerDay: Math.min(p.newRemaining, p.perDay) }))
  return { courses: plans, days }
}

export function inCourse(c: CardRef, course?: string): boolean {
  if (course === undefined) return true
  return c.course === course || (!!c.course && c.course.startsWith(`${course}/`))
}

/** `all` are the cards of the whole vault if `cards` are only those of a note or a folder. An exam sets the pace for its whole course. */
export function dueQueue<T extends CardRow>(cards: T[], states: Map<string, CardState>, courses: Course[], now: Date, course?: string, all = cards): T[] {
  const end = endOfDay(now).getTime()
  const overdue: T[] = []
  const later: T[] = []
  const fresh = new Map<string, T[]>()
  for (const c of cards) {
    if (!inCourse(c, course)) continue
    const s = states.get(c.key)
    if (!s) {
      const k = c.course ?? ""
      const list = fresh.get(k)
      if (list) list.push(c)
      else fresh.set(k, [c])
    } else if (s.card.state !== State.New) {
      const t = s.card.due.getTime()
      if (t <= now.getTime()) overdue.push(c)
      else if (t < end) later.push(c)
    }
  }
  const byDue = (a: T, b: T) => states.get(a.key)!.card.due.getTime() - states.get(b.key)!.card.due.getTime()
  overdue.sort(byDue)
  later.sort(byDue)
  const news = [...fresh].flatMap(([k, list]) => {
    const c = courses.find((x) => x.id === k)
    const newRemaining = all.filter((x) => (x.course ?? "") === k && !states.has(x.key)).length
    const perDay = newPerDay(c, newRemaining + newIntroducedToday(all, states, now, k), now)
    return list.slice(0, Math.max(0, perDay - newIntroducedToday(cards, states, now, k)))
  })
  return [...overdue, ...news, ...later]
}
