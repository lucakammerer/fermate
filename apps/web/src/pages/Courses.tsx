import type { Course, CourseStats } from "@fermate/core"
import { Calendar, Ellipsis, FileText, Pencil, Plus } from "lucide-react"
import { type ReactNode, useEffect, useId, useRef, useState } from "react"
import { Link, useLocation, useSearchParams } from "wouter"
import { Bar } from "../components/Bar"
import { CourseTiles } from "../components/CourseTiles"
import { Empty } from "../components/Empty"
import { FileRow } from "../components/FileRow"
import { Wait } from "../components/Wait"
import { useActions } from "../lib/actions"
import { api } from "../lib/api"
import { openMenu, tell } from "../lib/dialog"
import { dayOf, examLabel, minutesFor } from "../lib/exam"
import { percent, useI18n } from "../lib/i18n"
import { byPath, coursePath, notePath, useVault } from "../lib/vault"
import "./courses.css"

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

/** Exam, exam mode and how much to remember. */
function ExamSettings({ course, asked }: { course: Course; asked: boolean }) {
  const { t, locale } = useI18n()
  const id = useId()
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!asked) return
    section.current!.scrollIntoView({ block: "center" })
    section.current!.querySelector("input")!.focus({ preventScroll: true })
  }, [asked])
  const update = (patch: Patch) => void api.updateCourse(course.path, patch).catch(tell)
  const aim = Math.round(course.retention * 100)
  return (
    <section ref={section} className="sec">
      <h2>{t("courseSettings")}</h2>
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
    </section>
  )
}

function Numbers({ course, stats }: { course: Course; stats: CourseStats }) {
  const { t, locale } = useI18n()
  const { daysLeft, queue: due = 0, total, readiness } = stats
  return (
    <dl className="stats">
      <div>
        <dt>{t("exam")}</dt>
        <dd>{course.exam ? new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" }).format(dayOf(course.exam)) : t("none")}</dd>
        <dd>{course.exam ? examLabel(t, daysLeft) : <Link href={coursePath(course.id, true)}>{t("enterExam")}</Link>}</dd>
      </div>
      <div>
        <dt>{t("dueNow")}</dt>
        <dd>{t("nCards", { n: due })}</dd>
        <dd>{due ? t("aboutMin", { n: minutesFor(due) }) : t(total ? "allLearned" : "courseNoCards")}</dd>
      </div>
      {daysLeft !== undefined && daysLeft >= 0 && readiness !== null && (
        <div title={t("knownThen", { pct: percent(readiness, locale) })}>
          <dt>{t("onExamDay")}</dt>
          <dd>{percent(readiness, locale)}</dd>
          <dd>{t("likelyKnown")}</dd>
        </div>
      )}
    </dl>
  )
}

function CoursePage({ course, stats, asked }: { course: Course; stats?: CourseStats; asked: boolean }) {
  const { t } = useI18n()
  const { files } = useVault()
  const actions = useActions()
  const [, navigate] = useLocation()
  const notes = files.filter((f) => f.kind !== "asset" && f.path !== course.path && (course.id ? f.path.startsWith(`${course.id}/`) : false)).sort(byPath)
  return (
    <div className="in">
      <Bar title={course.title}>
        <button
          className="btn bare"
          aria-label={t("more")}
          aria-haspopup="menu"
          onClick={(e) =>
            openMenu(e, [
              { label: t("openCourseNote"), icon: FileText, run: () => navigate(notePath(course.path)) },
              { label: t("planner"), icon: Calendar, run: () => navigate("/plan") },
              !!course.id && { label: t("rename"), icon: Pencil, run: () => void actions.renameFolder(course.id, course) },
            ])
          }
        >
          <Ellipsis className="icon" />
        </button>
      </Bar>
      <div className="head">
        <h1>{course.title}</h1>
      </div>
      {stats && <Numbers course={course} stats={stats} />}
      {!!stats?.queue && (
        <Link href={`/review?course=${encodeURIComponent(course.id)}`} className="btn">
          {t("learnCards", { n: stats.queue })}
        </Link>
      )}
      <section className="sec">
        <h2>{t("notes")}</h2>
        <div className="entries">
          {notes.map((f) => (
            <FileRow key={f.path} file={f} about={f.cards ? t("nCards", { n: f.cards }) : undefined} />
          ))}
          {!notes.length && (
            <button className="entry" onClick={() => void actions.newNote(course.id)}>
              <Plus className="icon" />
              {t("newNote")}
            </button>
          )}
        </div>
      </section>
      <ExamSettings course={course} asked={asked} />
    </div>
  )
}

export function Courses() {
  const { t } = useI18n()
  const { courses, stats } = useVault()
  const actions = useActions()
  const [params] = useSearchParams()
  const shown = courses.find((c) => c.id === params.get("course"))
  if (shown) return <CoursePage course={shown} stats={stats?.courses.find((s) => s.id === shown.id)} asked={params.has("exam")} />
  const bar = <Bar title={t("courses")} />
  const add = (
    <button onClick={() => void actions.newCourse()} className="btn">
      {t("newCourse")}
    </button>
  )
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
    <div className="in">
      {bar}
      <div className="head">
        <h1>{t("courses")}</h1>
        {add}
      </div>
      <CourseTiles />
    </div>
  )
}
