import type { FileInfo } from "@fermate/core"
import { Calendar, ChevronLeft, GraduationCap } from "lucide-react"
import { Link } from "wouter"
import { Bar } from "../components/Bar"
import { Empty } from "../components/Empty"
import { FileRow } from "../components/FileRow"
import { useActions } from "../lib/actions"
import { endDemo, isDemo, isFramed } from "../lib/demo"
import { byExam } from "../lib/exam"
import { useI18n } from "../lib/i18n"
import { byPath, coursePath, folderOf, useVault } from "../lib/vault"

/** All notes: those of each course, then the others. On the phone it stands for the sidebar, so it leads to all that the dock has no room for. */
export function Notes() {
  const { t } = useI18n()
  const { files, courses, stats, pins } = useVault()
  const actions = useActions()
  const pages = files.filter((f) => f.kind !== "asset" && !courses.some((c) => c.path === f.path)).sort(byPath)
  const isIn = (id: string) => (f: FileInfo) => !!id && f.path.startsWith(`${id}/`)
  const rest = pages.filter((f) => !courses.some((c) => isIn(c.id)(f)))
  const pinned = pins.flatMap((p) => files.find((f) => f.path === p) ?? [])
  const list = (own: FileInfo[]) => (
    <div className="entries">
      {own.map((f) => (
        <FileRow key={f.path} file={f} about={[own === rest && folderOf(f.path), f.cards > 0 && t("nCards", { n: f.cards })].filter((x) => x).join(", ")} />
      ))}
    </div>
  )
  return (
    <div className="in">
      <Bar title={t("notes")} />
      <div className="head">
        <h1>{t("notes")}</h1>
      </div>
      {stats && !pages.length && !courses.length && (
        <Empty title={t("noNotes")} text={t("noCardsYetText")}>
          <button className="btn" onClick={() => void actions.newNote()}>
            {t("newNote")}
          </button>
        </Empty>
      )}
      {pinned.length > 0 && (
        <section className="sec phone">
          <h2>{t("pinned")}</h2>
          {list(pinned)}
        </section>
      )}
      {[...courses].sort(byExam).map((c) => (
        <section key={c.path} className="sec">
          <h2>
            <Link href={coursePath(c.id)}>{c.title}</Link>
          </h2>
          {list(pages.filter(isIn(c.id)))}
        </section>
      ))}
      {rest.length > 0 && (
        <section className="sec">
          {courses.length > 0 && <h2>{t("noCourse")}</h2>}
          {list(rest)}
        </section>
      )}
      <nav className="entries sec phone" aria-label={t("menu")}>
        <Link href="/courses" className="entry">
          <GraduationCap className="icon" />
          {t("courses")}
        </Link>
        <Link href="/plan" className="entry">
          <Calendar className="icon" />
          {t("planner")}
        </Link>
        {isDemo && !isFramed && (
          <button className="entry" onClick={endDemo}>
            <ChevronLeft className="icon" />
            {t("endDemo")}
          </button>
        )}
      </nav>
    </div>
  )
}
