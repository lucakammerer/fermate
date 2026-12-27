import type { CourseStats } from "@gyrus/core"
import { BookOpenText, FileText, Plus } from "lucide-react"
import { Link } from "wouter"
import { Empty } from "../components/Empty"
import { useActions } from "../lib/actions"
import { dayOf, examLabel } from "../lib/exam"
import { useI18n } from "../lib/i18n"
import { useTabs } from "../lib/tabs"
import { fileHref, folderOf, nameOf, notePath, useVault } from "../lib/vault"

function Exam({ course, href }: { course: CourseStats; href: string }) {
  const { t, locale } = useI18n()
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(dayOf(course.exam!))
  const known = Math.round((course.readiness ?? 0) * 100)
  return (
    <div className="row">
      <div>
        <div className="split">
          <Link href={href} className="b cut">
            {course.title}
          </Link>
          <span className="m">
            {day}, {examLabel(t, course.daysLeft)}
          </span>
        </div>
        <div className="bar" role="img" aria-label={`${known} %`} title={`${known} %`}>
          <i style={{ width: `${known}%` }} />
        </div>
      </div>
    </div>
  )
}

function Exams({ courses }: { courses: CourseStats[] }) {
  const { t } = useI18n()
  const { courses: all } = useVault()
  const actions = useActions()
  const next = courses.filter((c) => c.daysLeft !== undefined && c.daysLeft >= 0).sort((a, b) => a.daysLeft! - b.daysLeft!)
  return (
    <section className="card">
      <h2>{t("exams")}</h2>
      {next.map((c) => (
        <Exam key={c.id} course={c} href={notePath(all.find((x) => x.id === c.id)?.path ?? "")} />
      ))}
      <p className="m fine" style={{ marginTop: next.length ? 8 : 0 }}>
        {next.length ? t("barMeans") : courses.length ? t("noExamsYet") : t("noCoursesYet")}
      </p>
      {!next.length && (
        <div className="acts" style={{ marginTop: 16 }}>
          {courses.length ? (
            <Link href="/courses" className="btn alt">
              {t("enterExam")}
            </Link>
          ) : (
            <button className="btn alt" onClick={() => void actions.newCourse()}>
              <Plus className="icon" />
              {t("newCourse")}
            </button>
          )}
        </div>
      )}
    </section>
  )
}

/** The last opened files, and in a new browser those that were changed last. */
function Recent() {
  const { t } = useI18n()
  const { files, courses } = useVault()
  const { recent } = useTabs()
  const pages = files.filter((f) => f.kind !== "asset" && !/^templates\//i.test(f.path))
  const opened = recent.flatMap((p) => pages.find((f) => f.path === p) ?? [])
  const changed = pages.filter((f) => !recent.includes(f.path) && !courses.some((c) => c.path === f.path)).sort((a, b) => b.mtime - a.mtime)
  const tiles = [...opened, ...changed].slice(0, 3)
  if (!tiles.length) return null
  return (
    <section className="sec">
      <h2>{t("goOn")}</h2>
      <div className="g3">
        {tiles.map((f) => {
          const Icon = f.kind === "pdf" ? BookOpenText : FileText
          return (
            <Link key={f.path} href={fileHref(f)} className="tile">
              <Icon className="icon ic" />
              <b className="cut">{f.kind === "pdf" ? nameOf(f.path) : f.title}</b>
              <span className="m cut">{courses.find((c) => c.id === folderOf(f.path))?.title || folderOf(f.path) || t("notes")}</span>
            </Link>
          )
        })}
      </div>
    </section>
  )
}

export function Today() {
  const { t, locale } = useI18n()
  const { stats, offline, refresh } = useVault()
  const actions = useActions()
  if (!stats)
    return offline ? (
      <Empty title={t("offlineTitle")} text={t("noAnswer")}>
        <button className="btn" onClick={refresh}>
          {t("retry")}
        </button>
      </Empty>
    ) : null

  const queue = stats.queue ?? stats.due
  const tomorrow = stats.forecast[1]?.count ?? 0
  const newNote = (alt: boolean) => (
    <button className={alt ? "btn alt" : "btn"} onClick={() => void actions.newNote()}>
      <Plus className="icon" />
      {t("newNote")}
    </button>
  )

  return (
    <div className="in">
      <div className="head">
        <div>
          <h1>{t("today")}</h1>
          <p>{new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" }).format(new Date())}</p>
        </div>
        {stats.total > 0 && newNote(true)}
      </div>
      <div className="g2">
        <section className="card hero">
          {queue > 0 ? (
            <>
              <h2>{t("cardsWaiting", { n: queue })}</h2>
              <p>{t("dueNew", { due: stats.due, fresh: stats.newToday ?? 0 })}</p>
              <Link href="/review" className="btn">
                {t("startReview")}
              </Link>
            </>
          ) : stats.total ? (
            <>
              <h2>{t("allDone")}</h2>
              <p>{tomorrow ? t("tomorrowDue", { n: tomorrow }) : t("allDoneText")}</p>
              <Link href="/plan" className="btn">
                {t("openPlan")}
              </Link>
            </>
          ) : (
            <>
              <h2>{t("noCardsYet")}</h2>
              <p>{t("noCardsYetText")}</p>
              {newNote(false)}
            </>
          )}
        </section>
        <Exams courses={stats.courses} />
      </div>
      <Recent />
    </div>
  )
}
