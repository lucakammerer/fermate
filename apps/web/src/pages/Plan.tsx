import type { PlanCourse, PlanDay } from "@fermate/core"
import { type CSSProperties, useEffect, useState } from "react"
import { Link } from "wouter"
import { Bar } from "../components/Bar"
import { Empty } from "../components/Empty"
import { Wait } from "../components/Wait"
import { useActions } from "../lib/actions"
import { api, known } from "../lib/api"
import { useVaultEvents } from "../lib/events"
import { dayOf, examLabel } from "../lib/exam"
import { percent, useI18n } from "../lib/i18n"
import { coursePath, useVault } from "../lib/vault"
import "./courses.css"

/** How many days are shown at first. */
const FIRST = 14

function Day({ day, max, exams, several }: { day: PlanDay; max: number; exams: PlanCourse[]; several: boolean }) {
  const { t, locale } = useI18n()
  const due = day.items.reduce((s, x) => s + x.reviews, 0)
  const fresh = day.items.reduce((s, x) => s + x.new, 0)
  const total = due + fresh
  const cards = [due && t("nDue", { n: due }), fresh && t("nNew", { n: fresh })].filter((x) => x).join(", ")
  return (
    <li className="row day">
      <span className="cut">{new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" }).format(dayOf(day.day))}</span>
      <div>
        {exams.map((c) => (
          <p key={c.id} className="b">
            {t("examOf", { name: c.title })}
          </p>
        ))}
        {total > 0 && (
          <div className="bar" aria-hidden>
            <i style={{ "--part": total / max } as CSSProperties} />
          </div>
        )}
        {several && total > 0 && <p className="m fine cut">{day.items.map((x) => `${x.title || t("notes")} ${x.reviews + x.new}`).join(", ")}</p>}
      </div>
      <span className="m">{cards || (exams.length ? "" : t("free"))}</span>
    </li>
  )
}

export function Plan() {
  const { t, locale } = useI18n()
  const { stats, due, courses, offline, refresh } = useVault()
  const actions = useActions()
  const [plan, setPlan] = useState(() => known<{ courses: PlanCourse[]; days: PlanDay[] }>("/api/plan"))
  const [all, setAll] = useState(false)
  const [failed, setFailed] = useState(false)
  const load = () => void api.plan().then((p) => (setPlan(p), setFailed(false)), () => setFailed(true))
  useEffect(load, [])
  useVaultEvents(load)
  const bar = <Bar title={t("planner")} path={[{ href: "/", name: t("today") }]} />
  if (!plan || !stats)
    return offline || failed ? (
      <Empty title={t("offlineTitle")} text={t("noAnswer")}>
        {bar}
        <button className="btn" onClick={() => (refresh(), load())}>
          {t("retry")}
        </button>
      </Empty>
    ) : (
      <>
        {bar}
        <Wait />
      </>
    )
  if (!stats.total)
    return (
      <Empty title={t("noPlan")} text={t(courses.length ? "noCardsYetText" : "noPlanText")}>
        {bar}
        <button className="btn" onClick={() => void (courses.length ? actions.newNote() : actions.newCourse())}>
          {t(courses.length ? "newNote" : "newCourse")}
        </button>
      </Empty>
    )

  const max = Math.max(1, ...plan.days.map((d) => d.items.reduce((s, i) => s + i.reviews + i.new, 0)))
  // Days without anything to do are left out, except today.
  const days = plan.days.filter((d, i) => !i || d.items.length || plan.courses.some((c) => c.exam === d.day))
  const shown = all ? days : days.slice(0, FIRST)
  const several = plan.courses.length + Number(plan.days.some((d) => d.items.some((x) => !x.title))) > 1
  const week = stats.heatmap.slice(-7).reduce((s, d) => s + d.count, 0)
  const past = [
    t("weekLine", { n: week }),
    stats.streak > 1 && t("streakLine", { n: stats.streak }),
    stats.retention === null ? t("retentionNone") : t("retentionLine", { pct: percent(stats.retention, locale) }),
  ]

  return (
    <div className="in">
      {bar}
      <div className="head">
        <div>
          <h1>{t("planner")}</h1>
          <p>{t("planHint")}</p>
        </div>
        {due > 0 && (
          <Link href="/review" className="btn">
            {t("review")}
          </Link>
        )}
      </div>

      <ol className="days">
        {shown.map((d) => (
          <Day key={d.day} day={d} max={max} exams={plan.courses.filter((c) => c.exam === d.day)} several={several} />
        ))}
      </ol>
      {shown.length < days.length && (
        <button className="btn alt" onClick={() => setAll(true)}>
          {t("showMore", { n: days.length - FIRST })}
        </button>
      )}

      {plan.courses.length > 0 && (
        <section className="sec">
          <h2>{t("courses")}</h2>
          {plan.courses.map((c) => (
            <div key={c.id} className="row">
              <div>
                <div className="split">
                  <Link href={coursePath(c.id)} className="b cut">
                    {c.title}
                  </Link>
                  <span className="m">{c.exam ? `${new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(dayOf(c.exam))}, ${examLabel(t, c.daysLeft)}` : t("noExam")}</span>
                </div>
                <p className="m fine">{c.newRemaining ? t("planCourseLine", { n: c.newRemaining, perDay: c.newPerDay }) : t("planNoNew")}</p>
              </div>
            </div>
          ))}
        </section>
      )}

      <section className="sec">
        <h2>{t("past")}</h2>
        <p className="m">{past.filter((x) => x).join(" ")}</p>
      </section>
    </div>
  )
}
