export interface Course {
  id: string
  path: string
  title: string
  exam?: string
  examMode: boolean
  retention: number
  newPerDay?: number
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

export function courseFromNote(path: string, fm: Record<string, unknown>, title: string): Course {
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""
  const raw = fm.exam instanceof Date ? fm.exam.toISOString().slice(0, 10) : typeof fm.exam === "string" ? fm.exam.trim() : undefined
  const exam = raw && DATE.test(raw) ? raw : undefined
  const retention = typeof fm.retention === "number" && fm.retention > 0.7 && fm.retention < 0.99 ? fm.retention : 0.9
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

export function examStart(exam: string): Date {
  const [y, m, d] = exam.split("-").map(Number)
  return new Date(y, m - 1, d)
}
