export type Say = (key: "soon" | "minutes" | "hours" | "days" | "months" | "years", vars?: { n: string | number }) => string

function interval(t: Say, locale: string, due: Date, now: number, inDays: boolean): string {
  const minutes = Math.round((due.getTime() - now) / 60_000)
  const hours = Math.round(minutes / 60)
  const days = Math.round(hours / 24)
  const months = Math.round(days / 30.4)
  if (minutes < 2) return t("soon")
  if (minutes < 60) return t("minutes", { n: minutes })
  if (hours < 24) return t("hours", { n: hours })
  if (days < 31 || inDays) return t("days", { n: days })
  if (months < 12) return t("months", { n: months })
  const years = Math.round(days / 36.5) / 10
  return years === 1 ? t("years", { n: 1 }) : t("years", { n: years.toLocaleString(locale) })
}

/** When a card comes back after each grade. The website shows it too. */
export function intervals(t: Say, locale: string, dues: Date[], now = Date.now()): string[] {
  const labels = (inDays: boolean) => dues.map((due) => interval(t, locale, due, now, inDays))
  const short = labels(false)
  // Two answers that both say "in 2 months" can be weeks apart.
  return new Set(short).size < dues.length ? labels(true) : short
}
