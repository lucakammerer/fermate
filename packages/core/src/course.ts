import type { Card } from "./cards"
import type { ScheduleOpts } from "./schedule"
import type { CardRow } from "./types"

export interface Course {
  id: string
  path: string
  title: string
  exam?: string
  examMode: boolean
  retention: number
  newPerDay?: number
}

/** `2026-02-30` is no day, but `Date` takes it for 2 March. */
export function isDay(s: string): boolean {
  return /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s)
}

export function courseFromNote(path: string, fm: Record<string, unknown>, title: string): Course {
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""
  const day = typeof fm.exam === "string" ? fm.exam.trim() : ""
  const exam = isDay(day) ? day : undefined
  const retention = typeof fm.retention === "number" && fm.retention >= 0.7 && fm.retention <= 0.99 ? fm.retention : 0.9
  const newPerDay = typeof fm.new_per_day === "number" ? fm.new_per_day : undefined
  const examMode = typeof fm.exam_mode === "boolean" ? fm.exam_mode : Boolean(exam)
  return { id: dir, path, title: title === "course" ? dir.split("/").pop() || "Vault" : title, exam, examMode, retention, newPerDay }
}

export function isCourseFile(path: string): boolean {
  return path === "course.md" || path.endsWith("/course.md")
}

export function courseOf(path: string, courses: Course[]): Course | undefined {
  let best: Course | undefined
  for (const c of courses) {
    if (c.id === "" || path.startsWith(`${c.id}/`)) {
      if (!best || c.id.length > best.id.length) best = c
    }
  }
  return best
}

/** Puts a note before copies like "Note 2" or "Note (conflicted copy)", also if they are of its folder. */
export const comparePaths = (a: string, b: string) => {
  const [x, y] = [a, b].map((path) => path.replace(/\.md$/i, "").replaceAll("/", "\t"))
  return x.localeCompare(y) || a.localeCompare(b)
}

/** In the order in which new cards are asked. A copied note has the same ids, the first one counts. */
export function cardRows(cards: Card[], courses: Course[]): CardRow[] {
  const places = new Map([...new Set(cards.map((c) => c.path))].sort(comparePaths).map((path, i) => [path, i]))
  const rows = new Map<string, CardRow>()
  for (const c of [...cards].sort((a, b) => places.get(a.path)! - places.get(b.path)! || a.line - b.line)) {
    if (!rows.has(c.key)) rows.set(c.key, { ...c, course: courseOf(c.path, courses)?.id })
  }
  return [...rows.values()]
}

export function examStart(exam: string): Date {
  const [y, m, d] = exam.split("-").map(Number)
  return new Date(y, m - 1, d)
}

/** The start of the last day on which cards can be reviewed. That may be 23 or 25 hours before the exam day. */
export function dayBeforeExam(exam: string): Date {
  const day = examStart(exam)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1)
}

export function scheduleOpts(course?: Course): ScheduleOpts {
  return { retention: course?.retention ?? 0.9, lastDay: course?.exam && course.examMode ? dayBeforeExam(course.exam) : undefined }
}
