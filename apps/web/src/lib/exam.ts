import { daysUntil } from "@fermate/core"
import type { useI18n } from "./i18n"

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
