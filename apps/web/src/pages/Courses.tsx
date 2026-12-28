import type { Course, CourseStats } from "@fermate/core"
import { Plus } from "lucide-react"
import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from "react"
import { Link, useSearchParams } from "wouter"
import { Bar } from "../components/Bar"
import { Empty } from "../components/Empty"
import { Wait } from "../components/Wait"
import { useActions } from "../lib/actions"
import { api } from "../lib/api"
import { tell } from "../lib/dialog"
import { examLabel } from "../lib/exam"
import { percent, useI18n } from "../lib/i18n"
import { byPath, notePath, useVault } from "../lib/vault"
import "./lists.css"

type Patch = Parameters<typeof api.updateCourse>[1]

/** Shares of cards that can be the aim, in percent. */
const AIMS = Array.from({ length: 23 }, (_, i) => 97 - i)

/** While a year is typed, the field has the years 2, 20 and 202 on its way. */
function DateField({ id, value, onChange }: { id: string; value?: string; onChange: (day: string | null) => void }) {
  const [day, setDay] = useState(value ?? "")
  const typing = useRef(false)
  useEffect(() => {
    if (!typing.current) setDay(value ?? "")
  }, [value])
  return (
    <input
      id={id}
      type="date"
      className="input"
      value={day}
      onFocus={() => void (typing.current = true)}
      onChange={(e) => {
        const now = e.target.value
        setDay(now)
        if (now >= "2000" && now < "3000" && now !== value) onChange(now)
      }}
      onBlur={(e) => {
        typing.current = false
        const { value: now, validity } = e.target
        if (!now && !validity.badInput && value) onChange(null)
        else if (now !== value) setDay(now >= "2000" && now < "3000" ? now : (value ?? ""))
      }}
    />
  )
}

function Setting({ name, text, id, children }: { name: string; text?: string; id: string; children: ReactNode }) {
  return (
    <div className="row">
      <div>
        <label className="b" htmlFor={id}>
          {name}
        </label>
        {text && (
          <p className="m fine" id={`${id}-text`}>
            {text}
          </p>
        )}
      </div>
      {children}
    </div>
  )
}

function CourseCard({ course, stats, asked }: { course: Course; stats?: CourseStats; asked: boolean }) {
  const { t, locale } = useI18n()
  const id = useId()
  const card = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!asked) return
    card.current!.scrollIntoView({ block: "center" })
    card.current!.querySelector("input")!.focus({ preventScroll: true })
  }, [asked])
  const update = (patch: Patch) => void api.updateCourse(course.path, patch).catch(tell)
  const aim = Math.round(course.retention * 100)
  const known = stats?.readiness == null ? undefined : Math.round(stats.readiness * 100)
  const ahead = stats?.daysLeft !== undefined && stats.daysLeft >= 0

  return (
    <section ref={card} className="card">
      <div className="split">
        <div>
          <h2>
            <Link href={notePath(course.path)}>{course.title}</Link>
          </h2>
          {stats && <p className="m">{[stats.daysLeft !== undefined && t("examWhen", { when: examLabel(t, stats.daysLeft) }), stats.total ? t("courseLine", { due: stats.due, fresh: stats.new, total: stats.total }) : t("courseNoCards")].filter((x) => x).join(". ")}</p>}
        </div>
        {!!stats?.total && (
          <Link href={`/review?course=${encodeURIComponent(course.id)}`} className="btn alt">
            {t("review")}
          </Link>
        )}
      </div>
      {ahead && known !== undefined && (
        <div>
          <div className="bar" aria-hidden>
            <i style={{ "--part": known / 100 } as CSSProperties} />
          </div>
          <p className="m fine">{t("knownThen", { pct: percent(known / 100, locale) })}</p>
        </div>
      )}
      <div className="sets">
        <Setting name={t("examDate")} id={`${id}-exam`}>
          <DateField id={`${id}-exam`} value={course.exam} onChange={(exam) => update({ exam })} />
        </Setting>
        {course.exam && (
          <Setting name={t("examMode")} text={t("examModeHint")} id={`${id}-mode`}>
            <input id={`${id}-mode`} aria-describedby={`${id}-mode-text`} type="checkbox" role="switch" className="switch" checked={course.examMode} onChange={(e) => update({ exam_mode: e.target.checked })} />
          </Setting>
        )}
        <Setting name={t("targetRetention")} text={t("targetText")} id={`${id}-aim`}>
          <select id={`${id}-aim`} aria-describedby={`${id}-aim-text`} className="input" value={aim} onChange={(e) => update({ retention: Number(e.target.value) / 100 })}>
            {[...new Set([...AIMS, aim])].sort((a, b) => b - a).map((n) => (
              <option key={n} value={n}>
                {percent(n / 100, locale)}
              </option>
            ))}
          </select>
        </Setting>
      </div>
    </section>
  )
}

export function Courses() {
  const { t } = useI18n()
  const { courses, stats } = useVault()
  const actions = useActions()
  const [params] = useSearchParams()
  const add = (
    <button onClick={() => void actions.newCourse()} className="btn">
      <Plus className="icon" />
      {t("newCourse")}
    </button>
  )
  const bar = <Bar title={t("courses")} />
  if (!stats)
    return (
      <>
        {bar}
        <Wait />
      </>
    )
  if (!courses.length)
    return (
      <Empty title={t("noCourses")} text={t("noCoursesYet")}>
        {bar}
        {add}
      </Empty>
    )
  return (
    <div className="in courses">
      {bar}
      <div className="head">
        <h1>{t("courses")}</h1>
        {add}
      </div>
      {[...courses].sort(byPath).map((c) => (
        <CourseCard key={c.path} course={c} stats={stats.courses.find((s) => s.id === c.id)} asked={params.get("course") === c.id} />
      ))}
    </div>
  )
}
