import type { Course, CourseStats } from "@gyrus/core"
import { useEffect, useState } from "react"
import { Link, useLocation } from "wouter"
import { Page } from "../components/Section"
import { api } from "../lib/api"
import { useVaultEvents } from "../lib/events"
import { useI18n } from "../lib/i18n"
import { notePath, useVault } from "../lib/vault"
import { examLabel } from "./Dashboard"

const field = "border-b border-line bg-transparent py-0.5 tabular-nums outline-none focus:border-signal"

function CourseRow({ course, stats }: { course: Course; stats?: CourseStats }) {
  const { t, locale } = useI18n()
  const [retention, setRetention] = useState(String(Math.round(course.retention * 100)))
  useEffect(() => setRetention(String(Math.round(course.retention * 100))), [course.retention])
  const update = (patch: Parameters<typeof api.updateCourse>[1]) => void api.updateCourse(course.path, patch).catch((e: Error) => alert(e.message))
  const date = course.exam ? new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(new Date(`${course.exam}T12:00:00`)) : "–"
  const ready = stats?.readiness ?? null

  return (
    <li className="grid gap-x-10 gap-y-1 border-t border-line pb-14 pt-6 sm:grid-cols-[11rem_1fr]">
      <span className="tabular-nums text-muted sm:pt-[6px]">{date}</span>
      <div className="min-w-0 max-w-[62ch]">
        <h2 className="heading text-[clamp(1.5rem,4vw,1.75rem)] [overflow-wrap:anywhere]">
          <Link href={notePath(course.path)} className="underline decoration-transparent decoration-2 underline-offset-4 hover:decoration-signal">
            {course.title}
          </Link>
        </h2>
        {stats && <p className="mt-2 text-[17px]">{t("courseLine", { exam: examLabel(t, stats.daysLeft), due: stats.due, fresh: stats.new, total: stats.total })}</p>}
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[15px] text-muted">
          <div className="relative h-[3px] w-48 bg-bar">
            <div className="absolute inset-y-0 left-0 bg-fg" style={{ width: `${Math.round((ready ?? 0) * 100)}%` }} />
          </div>
          <span>
            <span className="tabular-nums text-fg">{ready === null ? "–" : `${Math.round(ready * 100)}%`}</span> {t("readyToday")}
          </span>
          <Link href={`/review?course=${encodeURIComponent(course.id)}`} className="link">
            {t("review")}
          </Link>
        </div>

        <div className="mt-8 flex flex-wrap items-baseline gap-x-10 gap-y-4 text-[15px]">
          <label className="flex items-baseline gap-3">
            <span className="label">{t("exam")}</span>
            <input type="date" value={course.exam ?? ""} onChange={(e) => update({ exam: e.target.value || null })} className={field} />
          </label>
          <label className="flex items-baseline gap-3">
            <span className="label">{t("targetRetention")}</span>
            <input
              inputMode="numeric"
              value={retention}
              onChange={(e) => setRetention(e.target.value.replace(/\D/g, ""))}
              onBlur={() => {
                const v = Number(retention) / 100
                if (v >= 0.75 && v <= 0.97 && v !== course.retention) update({ retention: v })
                else setRetention(String(Math.round(course.retention * 100)))
              }}
              className={`${field} w-10 text-right`}
              aria-describedby={`${course.id}-pct`}
            />
            <span id={`${course.id}-pct`} className="text-muted">
              %
            </span>
          </label>
          <label className="flex cursor-pointer items-baseline gap-3">
            <span className="label">{t("examMode")}</span>
            <input type="checkbox" checked={course.examMode} onChange={(e) => update({ exam_mode: e.target.checked })} className="peer sr-only" />
            <span className="underline decoration-line decoration-2 underline-offset-4 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-signal hover:decoration-signal">
              {course.examMode ? t("on") : t("off")}
            </span>
          </label>
        </div>
        <p className="mt-2 text-[14px] text-muted">{t("examModeHint")}</p>
      </div>
    </li>
  )
}

export function Courses() {
  const { t } = useI18n()
  const { courses, refresh } = useVault()
  const [, navigate] = useLocation()
  const [stats, setStats] = useState<CourseStats[]>([])
  const load = () => void api.stats().then((s) => setStats(s.courses), () => {})
  useEffect(load, [])
  useVaultEvents(load)

  const create = async () => {
    const name = prompt(t("newCourse"))?.trim()
    if (!name) return
    const r = await api.create(`${name}/course.md`, `---\ntitle: ${name}\nexam_mode: true\n---\n# ${name}\n\n`).catch((e: Error) => (alert(e.message), null))
    if (!r) return
    refresh()
    navigate(notePath(r.path))
  }

  return (
    <Page
      title={t("courses")}
      aside={
        <button onClick={() => void create()} className="link mb-3 text-[17px]">
          {t("newCourse")}
        </button>
      }
    >
      {courses.length ? (
        <ul>
          {courses.map((c) => (
            <CourseRow key={c.path} course={c} stats={stats.find((s) => s.id === c.id)} />
          ))}
        </ul>
      ) : (
        <p className="max-w-[44ch] text-[22px] leading-snug">{t("noCourses")}</p>
      )}
    </Page>
  )
}
