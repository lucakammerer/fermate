import type { Course, CourseStats } from "@gyrus/core"
import { Plus } from "lucide-react"
import { useEffect, useState } from "react"
import { Link, useLocation } from "wouter"
import { Meter, Page } from "../components/Section"
import { api } from "../lib/api"
import { useVaultEvents } from "../lib/events"
import { useI18n } from "../lib/i18n"
import { notePath, useVault } from "../lib/vault"
import { examLabel } from "./Dashboard"

function CourseRow({ course, stats }: { course: Course; stats?: CourseStats }) {
  const { t } = useI18n()
  const [retention, setRetention] = useState(String(course.retention))
  useEffect(() => setRetention(String(course.retention)), [course.retention])
  const update = (patch: Parameters<typeof api.updateCourse>[1]) => void api.updateCourse(course.path, patch)

  return (
    <section className="grid gap-x-10 gap-y-5 border-t border-line pb-10 pt-4 md:grid-cols-[13rem_1fr]">
      <div className="min-w-0">
        <h2 className="heading text-[20px] [overflow-wrap:anywhere]">
          <Link href={notePath(course.path)} className="link">
            {course.title}
          </Link>
        </h2>
        <p className="mt-1 text-[14px] text-muted">{course.id}/</p>
      </div>
      <div className="grid gap-x-10 gap-y-5 sm:grid-cols-2">
        <label className="block">
          <span className="label block">{t("exam")}</span>
          <input
            type="date"
            value={course.exam ?? ""}
            onChange={(e) => update({ exam: e.target.value || null })}
            className="mt-1 w-full border-b border-line bg-transparent py-1 tabular-nums outline-none focus:border-signal"
          />
          <span className="mt-1 block text-[13px] text-muted">{examLabel(t, stats?.daysLeft)}</span>
        </label>
        <label className="block">
          <span className="label block">{t("targetRetention")}</span>
          <input
            type="number"
            min={0.75}
            max={0.97}
            step={0.01}
            value={retention}
            onChange={(e) => setRetention(e.target.value)}
            onBlur={() => {
              const v = Number(retention)
              if (v >= 0.75 && v <= 0.97 && v !== course.retention) update({ retention: v })
            }}
            className="mt-1 w-full border-b border-line bg-transparent py-1 tabular-nums outline-none focus:border-signal"
          />
        </label>
        <label className="flex cursor-pointer items-start gap-3 sm:col-span-2">
          <input type="checkbox" checked={course.examMode} onChange={(e) => update({ exam_mode: e.target.checked })} className="peer sr-only" />
          <span className="mt-1 grid size-4 shrink-0 place-content-center border border-fg peer-checked:border-signal peer-checked:bg-signal peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-signal">
            {course.examMode && <span className="block size-1.5 bg-bg" />}
          </span>
          <span>
            <span className="block">{t("examMode")}</span>
            <span className="block text-[14px] text-muted">{t("examModeHint")}</span>
          </span>
        </label>
        {stats && (
          <div className="sm:col-span-2">
            <div className="mb-2 flex flex-wrap gap-x-5 text-[14px] tabular-nums text-muted">
              <span>
                <span className={stats.due ? "text-signal" : "text-fg"}>{stats.due}</span> {t("due").toLowerCase()}
              </span>
              <span>
                <span className="text-fg">{stats.new}</span> {t("new").toLowerCase()}
              </span>
              <span>
                <span className="text-fg">{stats.total}</span> {t("cards")}
              </span>
              <Link href={`/review?course=${encodeURIComponent(course.id)}`} className="link">
                {t("startReview")}
              </Link>
            </div>
            <div className="mb-1 text-[12px] text-muted">{t("examReadiness")}</div>
            <Meter value={stats.readiness} />
          </div>
        )}
      </div>
    </section>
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
    const r = await api.create(`${name}/course.md`, `---\ntitle: ${name}\nexam_mode: true\n---\n# ${name}\n\n`)
    refresh()
    navigate(notePath(r.path))
  }

  return (
    <Page
      title={t("courses")}
      aside={
        <button onClick={() => void create()} className="mb-2 flex items-center gap-2 border border-line px-3 py-1.5 text-[15px] hover:border-signal">
          <Plus size={15} /> {t("newCourse")}
        </button>
      }
    >
      {courses.map((c) => (
        <CourseRow key={c.path} course={c} stats={stats.find((s) => s.id === c.id)} />
      ))}
    </Page>
  )
}
