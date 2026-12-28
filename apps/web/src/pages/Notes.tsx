import type { FileInfo } from "@fermate/core"
import { BookOpenText, Calendar, ChevronLeft, FileText, GraduationCap } from "lucide-react"
import { Link } from "wouter"
import { Bar } from "../components/Bar"
import { endDemo, isDemo, isFramed } from "../lib/demo"
import { useI18n } from "../lib/i18n"
import { byPath, fileHref, folderOf, nameOf, notePath, useVault } from "../lib/vault"

/** All notes: those of each course, then the others. On the phone it stands for the sidebar, so it leads to all that the dock has no room for. */
export function Notes() {
  const { t } = useI18n()
  const { files, courses } = useVault()
  const pages = files.filter((f) => f.kind !== "asset" && !courses.some((c) => c.path === f.path)).sort(byPath)
  const isIn = (id: string) => (f: FileInfo) => !!id && f.path.startsWith(`${id}/`)
  const rest = pages.filter((f) => !courses.some((c) => isIn(c.id)(f)))
  const list = (own: FileInfo[]) => (
    <div className="entries">
      {own.map((f) => (
        <Link key={f.path} href={fileHref(f)} className="entry">
          {f.kind === "pdf" ? <BookOpenText className="icon" /> : <FileText className="icon" />}
          <span className="cut">{f.kind === "pdf" ? nameOf(f.path) : f.title}</span>
          <small>{own === rest && folderOf(f.path)}</small>
        </Link>
      ))}
    </div>
  )
  return (
    <div className="in">
      <Bar title={t("notes")} />
      <div className="head">
        <h1>{t("notes")}</h1>
      </div>
      {[...courses].sort(byPath).map((c) => (
        <section key={c.path} className="sec">
          <h2>
            <Link href={notePath(c.path)}>{c.title}</Link>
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
        <Link href="/plan" className="entry">
          <Calendar className="icon" />
          {t("planner")}
        </Link>
        <Link href="/courses" className="entry">
          <GraduationCap className="icon" />
          {t("courses")}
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
