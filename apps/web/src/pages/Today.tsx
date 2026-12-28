import type { FileInfo } from "@fermate/core"
import { BookOpenText, FileText } from "lucide-react"
import { useEffect } from "react"
import { Link } from "wouter"
import { Bar } from "../components/Bar"
import { Empty } from "../components/Empty"
import { Wait } from "../components/Wait"
import { useActions } from "../lib/actions"
import { askAhead } from "../lib/api"
import { base } from "../lib/base"
import { examLabel } from "../lib/exam"
import { useI18n } from "../lib/i18n"
import { useNav } from "../lib/nav"
import { fileHref, nameOf, notePath, usePlaceOf, useVault } from "../lib/vault"
import photo from "../photo.jpg"
import "./today.css"

/** How long a card takes on the average, in seconds. */
const CARD_S = 20

function Courses() {
  const { t } = useI18n()
  const { stats, courses } = useVault()
  if (!stats?.courses.length) return null
  return (
    <section className="sec">
      <h2>{t("courses")}</h2>
      <div className="tiles">
        {stats.courses.map((c) => (
          <Link key={c.id} href={notePath(courses.find((x) => x.id === c.id)?.path ?? "")} className="tile">
            <b className="cut">{c.title}</b>
            <span className="m">{[t("examWhen", { when: examLabel(t, c.daysLeft) }), c.due ? t("cardsDue", { n: c.due }) : t("nothingDue")].join(", ")}</span>
          </Link>
        ))}
      </div>
    </section>
  )
}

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
          <Link key={f.path} href={fileHref(f)} className="entry">
            {f.kind === "pdf" ? <BookOpenText className="icon" /> : <FileText className="icon" />}
            <span className="cut">{f.kind === "pdf" ? nameOf(f.path) : f.title}</span>
            <small>{placeOf(f.path)}</small>
          </Link>
        ))}
      </div>
    </section>
  )
}

export function Today() {
  const { t, locale } = useI18n()
  const { stats, offline, refresh } = useVault()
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
          <span>{t("dueToday", { min: Math.max(1, Math.round((queue * CARD_S) / 60)) })}</span>
          <em>{t("review")}</em>
        </Link>
      ) : (
        <div className="hero">
          {picture}
          <strong>{t(stats.total ? "allDone" : "noCardsYet")}</strong>
          <span>{stats.total ? (tomorrow ? t("tomorrowDue", { n: tomorrow }) : t("allDoneText")) : t("noCardsYetText")}</span>
          {!stats.total && (
            <button className="btn" onClick={() => void actions.newNote()}>
              {t("newNote")}
            </button>
          )}
        </div>
      )}
      <Courses />
      <Recent />
    </div>
  )
}
