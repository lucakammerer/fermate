import type { FileInfo } from "@fermate/core"
import { useEffect } from "react"
import { Link } from "wouter"
import { Bar } from "../components/Bar"
import { CourseTiles } from "../components/CourseTiles"
import { Empty } from "../components/Empty"
import { FileRow } from "../components/FileRow"
import { Wait } from "../components/Wait"
import { useActions } from "../lib/actions"
import { askAhead } from "../lib/api"
import { base } from "../lib/base"
import { minutesFor } from "../lib/exam"
import { useI18n } from "../lib/i18n"
import { useNav } from "../lib/nav"
import { usePlaceOf, useVault } from "../lib/vault"
import photo from "../photo.jpg"
import "./today.css"

/** The last opened files, and as long as there are few those that were changed last. */
function Recent() {
  const { t } = useI18n()
  const { files, courses } = useVault()
  const { recent } = useNav()
  const placeOf = usePlaceOf()
  const pages = files.filter((f) => f.kind !== "asset" && !/^templates\//i.test(f.path))
  const opened = recent.flatMap((p) => pages.find((f) => f.path === p) ?? [])
  const changed = pages.filter((f) => !recent.includes(f.path) && !courses.some((c) => c.path === f.path)).sort((a, b) => b.mtime - a.mtime)
  const shown: FileInfo[] = [...opened, ...changed].slice(0, 3)
  if (!shown.length) return null
  return (
    <section className="sec">
      <h2>{t("recent")}</h2>
      <div className="entries">
        {shown.map((f) => (
          <FileRow key={f.path} file={f} about={placeOf(f.path)} />
        ))}
      </div>
    </section>
  )
}

export function Today() {
  const { t, locale } = useI18n()
  const { stats, courses, offline, refresh } = useVault()
  const actions = useActions()
  // The first card is there when somebody starts to study.
  useEffect(() => askAhead(`${base}/review`), [stats])
  const bar = <Bar title={t("today")} />
  if (!stats)
    return (
      <>
        {bar}
        {offline ? (
          <Empty title={t("offlineTitle")} text={t("noAnswer")}>
            <button className="btn" onClick={refresh}>
              {t("retry")}
            </button>
          </Empty>
        ) : (
          <Wait />
        )}
      </>
    )

  const queue = stats.queue ?? stats.due
  const tomorrow = stats.forecast[1]?.count ?? 0
  const picture = <img src={photo} alt="" className="photo" decoding="sync" draggable={false} />
  return (
    <div className="in">
      {bar}
      <div className="head">
        <div>
          <h1>{t("today")}</h1>
          <p>{new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" }).format(new Date())}</p>
        </div>
      </div>
      {queue > 0 ? (
        <Link href="/review" className="hero" data-card>
          {picture}
          <strong>{t("nCards", { n: queue })}</strong>
          <span>{t("dueToday", { n: minutesFor(queue) })}</span>
          <em>{t("review")}</em>
        </Link>
      ) : (
        <div className="hero">
          {picture}
          <strong>{t(stats.total ? "allDone" : "noCardsYet")}</strong>
          <span>{stats.total ? `${t("allDoneText")} ${tomorrow ? t("tomorrowDue", { n: tomorrow }) : ""}` : t("noCardsYetText")}</span>
          {!stats.total && (
            <button className="btn" onClick={() => void actions.newNote()}>
              {t("newNote")}
            </button>
          )}
        </div>
      )}
      <section className="sec">
        <h2 className="split">
          {t("courses")}
          {stats.total > 0 && <Link href="/plan">{t("planner")}</Link>}
        </h2>
        {courses.length ? (
          <CourseTiles />
        ) : (
          <div className="card split">
            <p className="m">{t("noCoursesYet")}</p>
            <button className="btn alt" onClick={() => void actions.newCourse()}>
              {t("newCourse")}
            </button>
          </div>
        )}
      </section>
      <Recent />
    </div>
  )
}
