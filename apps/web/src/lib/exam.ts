import { type Course, daysUntil } from "@fermate/core"
import type { useI18n } from "./i18n"
import { byPath } from "./vault"

/** A day like "2027-01-17" as a date at noon, which no time zone moves to another day. */
export const dayOf = (day: string) => new Date(`${day}T12:00:00`)

export function examLabel(t: ReturnType<typeof useI18n>["t"], daysLeft?: number) {
  if (daysLeft === undefined) return t("noExam")
  if (daysLeft === 0) return t("examToday")
  if (daysLeft < 0) return t("examPast")
  return t("examIn", { n: daysLeft })
}

/** "18. Jan., in 21 Tagen" */
export const examDay = (t: ReturnType<typeof useI18n>["t"], locale: string, exam: string) =>
  `${new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(dayOf(exam))}, ${examLabel(t, daysUntil(exam, new Date()))}`

/** "Prüfung in 21 Tagen" */
export const examLine = (t: ReturnType<typeof useI18n>["t"], daysLeft?: number) => (daysLeft === undefined ? t("noExam") : t("examWhen", { when: examLabel(t, daysLeft) }))

/** The next exam comes first, courses without one follow. */
export const byExam = (a: Course, b: Course) => next(a) - next(b) || byPath(a, b)
const next = ({ exam }: Course) => {
  const left = exam ? daysUntil(exam, new Date()) : -1
  return left < 0 ? 1e6 : left
}

/** How long a card takes on the average, in seconds. */
const CARD_S = 20
export const minutesFor = (cards: number) => Math.max(1, Math.round((cards * CARD_S) / 60))
