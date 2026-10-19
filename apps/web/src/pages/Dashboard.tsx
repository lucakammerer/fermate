import type { Stats } from "@gyrus/core"
import { ArrowRight } from "lucide-react"
import { useEffect, useState } from "react"
import { Link } from "wouter"
import { Bars, Heatmap } from "../components/Charts"
import { Meter, Page, Section } from "../components/Section"
import { api } from "../lib/api"
import { useVaultEvents } from "../lib/events"
import { useI18n } from "../lib/i18n"
import { notePath, useVault } from "../lib/vault"

function Figure({ value, label, accent }: { value: string | number; label: string; accent?: boolean }) {
  return (
    <div>
      <div className={`display text-[clamp(2.4rem,5vw,3.6rem)] tabular-nums ${accent ? "text-signal" : ""}`}>{value}</div>
      <div className="mt-1 text-[14px] text-muted">{label}</div>
    </div>
  )
}

export function examLabel(t: ReturnType<typeof useI18n>["t"], daysLeft?: number) {
  if (daysLeft === undefined) return t("noExam")
  if (daysLeft === 0) return t("examToday")
  if (daysLeft < 0) return t("examPast")
  return t("examIn", { n: daysLeft })
}

export function Dashboard() {
  const { t, locale } = useI18n()
  const { courses } = useVault()
  const [stats, setStats] = useState<Stats | null>(null)
  const load = () => void api.stats().then(setStats, () => {})
  useEffect(load, [])
  useVaultEvents(load)

  const date = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" }).format(new Date())
  const dateFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" })

  return (
    <Page title={t("today")} aside={<p className="pb-2 text-[15px] text-muted">{date}</p>}>
      {stats && (
        <>
          <Section title={t("queue")} hint={t("queueHint")}>
            <div className="grid grid-cols-2 gap-8 sm:grid-cols-4">
              <Figure value={stats.due} label={t("due")} accent={stats.due > 0} />
              <Figure value={stats.newToday ?? 0} label={t("newToday")} />
              <Figure value={stats.reviewsToday} label={t("reviewsToday")} />
              <Figure value={stats.streak} label={`${t("streak")}, ${t("days")}`} />
            </div>
            <Link href="/review" className="mt-8 inline-flex items-center gap-2 border border-fg bg-fg px-5 py-2.5 text-bg hover:border-signal hover:bg-signal">
              {t("startReview")} <ArrowRight size={16} />
            </Link>
          </Section>

          <Section title={t("courses")} hint={t("readinessHint")}>
            <ul className="divide-y divide-line border-y border-line">
              {stats.courses.map((c) => {
                const course = courses.find((x) => x.id === c.id)
                return (
                  <li key={c.id} className="grid gap-x-6 gap-y-2 py-4 sm:grid-cols-[minmax(0,1fr)_14rem]">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-baseline gap-x-4">
                        <Link href={course ? notePath(course.path) : "/courses"} className="heading link text-[20px]">
                          {c.title}
                        </Link>
                        <span className="text-[14px] tabular-nums text-muted">
                          {c.exam ? `${t("exam")} ${dateFmt.format(new Date(`${c.exam}T12:00:00`))}, ${examLabel(t, c.daysLeft)}` : t("noExam")}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-5 text-[14px] tabular-nums text-muted">
                        <span>
                          <span className={c.due ? "text-signal" : "text-fg"}>{c.due}</span> {t("due").toLowerCase()}
                        </span>
                        <span>
                          <span className="text-fg">{c.new}</span> {t("new").toLowerCase()}
                        </span>
                        <span>
                          <span className="text-fg">{c.total}</span> {t("cards")}
                        </span>
                        <Link href={`/review?course=${encodeURIComponent(c.id)}`} className="link">
                          {t("review")}
                        </Link>
                      </div>
                    </div>
                    <div className="self-center">
                      <div className="mb-1 text-[12px] text-muted">{t("examReadiness")}</div>
                      <Meter value={c.readiness} />
                    </div>
                  </li>
                )
              })}
            </ul>
          </Section>

          <Section title={t("activity")}>
            <Heatmap days={stats.heatmap} />
          </Section>

          <Section title={t("retention")}>
            <Figure value={stats.retention === null ? "–" : `${Math.round(stats.retention * 100)}%`} label={t("retentionHint")} />
          </Section>

          <Section title={t("forecast")} hint={t("forecastHint")}>
            <Bars days={stats.forecast} />
          </Section>
        </>
      )}
    </Page>
  )
}
