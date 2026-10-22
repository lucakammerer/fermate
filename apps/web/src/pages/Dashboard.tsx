import type { Stats } from "@gyrus/core"
import { useEffect, useState } from "react"
import { Link } from "wouter"
import { Skyline } from "../components/Charts"
import { Section } from "../components/Section"
import { api } from "../lib/api"
import { useVaultEvents } from "../lib/events"
import { useI18n } from "../lib/i18n"
import { notePath, useVault } from "../lib/vault"

export function examLabel(t: ReturnType<typeof useI18n>["t"], daysLeft?: number) {
  if (daysLeft === undefined) return t("noExam")
  if (daysLeft === 0) return t("examToday")
  if (daysLeft < 0) return t("examPast")
  return t("examIn", { n: daysLeft })
}

const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`)

function intro(lang: string, due: number, fresh: number): string {
  if (lang === "de") {
    const d = `${due} ${due === 1 ? "Karte ist" : "Karten sind"} fällig`
    const f = `${fresh} ${fresh === 1 ? "neue Karte wartet" : "neue Karten warten"}`
    return due && fresh ? `${d} und ${f}.` : due ? `${d}.` : `${f}.`
  }
  const d = `${due} ${due === 1 ? "card is" : "cards are"} due`
  const f = `${fresh} new ${fresh === 1 ? "card is" : "cards are"} ready`
  return due && fresh ? `${d} and ${fresh} new ${fresh === 1 ? "one is" : "ones are"} ready.` : due ? `${d}.` : `${f}.`
}

export function Dashboard() {
  const { t, locale, lang } = useI18n()
  const { courses } = useVault()
  const [stats, setStats] = useState<Stats | null>(null)
  const load = () => void api.stats().then(setStats, () => {})
  useEffect(load, [])
  useVaultEvents(load)
  if (!stats) return null

  const dateFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" })
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "long" }).format(new Date())
  const next = stats.courses.filter((c) => c.daysLeft !== undefined && c.daysLeft >= 0).sort((a, b) => a.daysLeft! - b.daysLeft!)[0]
  const queue = stats.queue ?? stats.due

  return (
    <div className="mx-auto max-w-6xl px-5 pb-24 pt-8 sm:px-10">
      {stats.heatmap.some((d) => d.count) || stats.forecast.some((d) => d.count) ? (
        <Skyline heatmap={stats.heatmap} forecast={stats.forecast} reviewsToday={stats.reviewsToday} courses={stats.courses} />
      ) : null}

      <h1 className="display mt-16 text-[clamp(3rem,8vw,6.5rem)]">{weekday}</h1>
      <p className="mt-10 max-w-[38ch] text-[clamp(1.4rem,2.6vw,1.85rem)] leading-[1.3]">
        {queue ? intro(lang, stats.due, stats.newToday ?? 0) : stats.total ? t("introDone") : t("introEmpty")}
        {next && ` ${t("introExam", { course: next.title, days: next.daysLeft!, ready: pct(next.readiness) })}`}
      </p>
      <div className="mt-10 flex flex-wrap items-center gap-x-8 gap-y-4">
        {queue > 0 && (
          <Link href="/review" className="bg-fg px-6 py-3 text-[17px] text-bg hover:bg-signal">
            {t("startReviewN", { n: queue })}
          </Link>
        )}
        <Link href="/plan" className="link text-[17px]">
          {t("seePlan")}
        </Link>
      </div>

      <div className="mt-24">
        <Section title={t("courses")}>
          {!stats.courses.length && (
            <p className="max-w-[60ch]">
              {t("noCoursesShort")}{" "}
              <Link href="/courses" className="link">
                {t("newCourse")}
              </Link>
            </p>
          )}
          <ul className="space-y-10">
            {stats.courses.map((c) => {
              const course = courses.find((x) => x.id === c.id)
              return (
                <li key={c.id} className="grid grid-cols-[4.5rem_1fr] gap-x-4 sm:grid-cols-[5.5rem_1fr]">
                  <span className="pt-[5px] tabular-nums text-muted">{c.exam ? dateFmt.format(new Date(`${c.exam}T12:00:00`)) : "–"}</span>
                  <div className="min-w-0 max-w-[60ch]">
                    <h3 className="heading text-[24px]">
                      <Link href={course ? notePath(course.path) : "/courses"} className="underline decoration-transparent decoration-2 underline-offset-4 hover:decoration-signal">
                        {c.title}
                      </Link>
                    </h3>
                    <p className="mt-1.5">{t("courseLine", { exam: examLabel(t, c.daysLeft), due: c.due, fresh: c.new, total: c.total })}</p>
                    <div className="mt-3 flex items-center gap-4 text-[15px] text-muted">
                      <div className="relative h-[3px] w-48 bg-bar">
                        <div className="absolute inset-y-0 left-0 bg-fg" style={{ width: `${Math.round((c.readiness ?? 0) * 100)}%` }} />
                      </div>
                      <span>
                        <span className="tabular-nums text-fg">{pct(c.readiness)}</span> {t("readyToday")}
                      </span>
                      <Link href={`/review?course=${encodeURIComponent(c.id)}`} className="link">
                        {t("review")}
                      </Link>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </Section>
        {stats.total > 0 && <Section title={t("retention")}>
          <p className="max-w-[60ch]">
            {stats.retention === null ? t("retentionNone") : t("retentionLine", { pct: pct(stats.retention) })} {stats.streak > 1 && t("streakLine", { n: stats.streak })}
          </p>
        </Section>}
      </div>
    </div>
  )
}
