import { APP_NAME, type Course, type FileInfo, daysUntil } from "@fermate/core"
import { BookOpenText, Calendar, ChevronDown, ChevronRight, Columns2, Ellipsis, ExternalLink, FileText, Folder, FolderInput, FolderOpen, GraduationCap, Hash, House, type LucideIcon, Pencil, Pin, PinOff, Plus, Search, SlidersHorizontal, Trash2 } from "lucide-react"
import { type CSSProperties, type DragEvent, type MouseEvent, type ReactNode, useEffect, useMemo, useState } from "react"
import { Link, useLocation } from "wouter"
import { useActions } from "../lib/actions"
import { api } from "../lib/api"
import { base } from "../lib/base"
import { type Menu, openMenu } from "../lib/dialog"
import { useI18n } from "../lib/i18n"
import { keep } from "../lib/keep"
import { parse, tabs, useTabs } from "../lib/tabs"
import { byPath, fileHref, folderOf, nameOf, notePath, titleOf, useVault } from "../lib/vault"
import { Mark } from "./Mark"
import { Cards } from "./icons"

const DRAGGED = "text/fermate-path"

/** Folds that the user has set, by path. The others open with the note that is shown. */
function useFolds() {
  const [folds, setFolds] = useState<Record<string, boolean>>(() => JSON.parse(localStorage.getItem("fermate.tree") ?? "{}"))
  useEffect(() => keep("fermate.tree", JSON.stringify(folds)), [folds])
  return { folds, fold: (path: string, open: boolean) => setFolds((f) => ({ ...f, [path]: open })) }
}

interface Shared extends ReturnType<typeof useFolds> {
  files: FileInfo[]
  shown?: string
}

/** A row that takes dropped notes and has a menu. */
function Row({ folder, items, few, children }: { folder?: string; items: Menu["items"]; few?: boolean; children: ReactNode }) {
  const { t } = useI18n()
  const { moveInto } = useActions()
  const [over, setOver] = useState(false)
  const drop =
    folder === undefined
      ? {}
      : {
          onDragOver: (e: DragEvent) => e.dataTransfer.types.includes(DRAGGED) && (e.preventDefault(), setOver(true)),
          onDragLeave: () => setOver(false),
          onDrop: (e: DragEvent) => {
            e.preventDefault()
            setOver(false)
            const path = e.dataTransfer.getData(DRAGGED)
            if (path) void moveInto(path, folder)
          },
        }
  const open = (e: MouseEvent) => openMenu(e, items)
  return (
    <div className={`with${over ? " drop" : ""}`} onContextMenu={open} {...drop}>
      {children}
      <button className={`more${few ? " few" : ""}`} aria-label={t("more")} aria-haspopup="menu" onClick={open}>
        <Ellipsis className="icon" />
      </button>
    </div>
  )
}

function FileRow({ file, depth, icon: Icon, shared: { shown } }: { file: FileInfo; depth?: number; icon?: LucideIcon; shared: Shared }) {
  const { t } = useI18n()
  const { pins, togglePin, setSide } = useVault()
  const actions = useActions()
  const note = file.kind === "note"
  const on = shown === file.path
  const pinned = pins.includes(file.path)
  // It has the same title as its PDF.
  const ofPdf = file.path.endsWith(" highlights.md") && nameOf(file.path) !== file.title
  return (
    <Row
      few
      items={[
        { label: t("openInTab"), icon: ExternalLink, run: () => tabs.open(base + fileHref(file)) },
        !!shown && !on && { label: t("openSideShort"), icon: Columns2, run: () => setSide(file.path) },
        note && { label: pinned ? t("unpin") : t("pin"), icon: pinned ? PinOff : Pin, run: () => togglePin(file.path) },
        note && { label: t("rename"), icon: Pencil, run: () => void actions.rename(file.path) },
        { label: t("move"), icon: FolderInput, run: () => void actions.move(file.path) },
        note && "line",
        note && { label: t("delete"), icon: Trash2, danger: true, run: () => void actions.remove(file.path) },
      ]}
    >
      <Link href={fileHref(file)} title={file.path} aria-current={on ? "page" : undefined} className={`nav${on ? " on" : ""}${Icon ? "" : " sub"}`} style={{ "--depth": depth ?? 0 } as CSSProperties} draggable onDragStart={(e: DragEvent) => e.dataTransfer.setData(DRAGGED, file.path)}>
        {Icon && <Icon className="icon" />}
        <span className="cut">{note ? file.title : nameOf(file.path).replace(/\.pdf$/i, "")}</span>
        {(file.kind === "pdf" || ofPdf) && <small>{ofPdf ? t("highlights") : "PDF"}</small>}
      </Link>
    </Row>
  )
}

const inside = (files: FileInfo[], dir: string) => files.filter((f) => f.path.startsWith(`${dir}/`))

/** The notes of a folder and the folders in it. */
function Files({ dir, files, depth, top, shared }: { dir: string; files: FileInfo[]; depth: number; top?: boolean; shared: Shared }) {
  const own = files.filter((f) => folderOf(f.path) === dir)
  const rest = files.filter((f) => folderOf(f.path) !== dir)
  const dirs = [...new Set(rest.map((f) => f.path.slice(dir ? dir.length + 1 : 0).split("/")[0]))]
  return (
    <>
      {own.map((f) => (
        <FileRow key={f.path} file={f} depth={depth} icon={top ? (f.kind === "pdf" ? BookOpenText : FileText) : undefined} shared={shared} />
      ))}
      {dirs.map((name) => (
        <FolderRow key={name} dir={dir ? `${dir}/${name}` : name} files={rest} depth={depth} top={top} shared={shared} />
      ))}
    </>
  )
}

function FolderRow({ dir, files, depth, top, shared }: { dir: string; files: FileInfo[]; depth: number; top?: boolean; shared: Shared }) {
  const { t } = useI18n()
  const actions = useActions()
  const open = shared.folds[dir] ?? !!shared.shown?.startsWith(`${dir}/`)
  const Icon = open ? FolderOpen : Folder
  return (
    <>
      <Row
        folder={dir}
        items={[
          { label: t("newNote"), icon: Plus, run: () => void actions.newNote(dir) },
          { label: t("rename"), icon: Pencil, run: () => void actions.renameFolder(dir) },
        ]}
      >
        <button className={`nav${top ? "" : " sub"}`} style={{ "--depth": depth } as CSSProperties} aria-expanded={open} onClick={() => shared.fold(dir, !open)}>
          <Icon className="icon" />
          <span className="cut">{nameOf(dir)}</span>
        </button>
      </Row>
      {open && <Files dir={dir} files={inside(files, dir)} depth={top ? 0 : depth + 1} shared={shared} />}
    </>
  )
}

function CourseRow({ course, first, shared }: { course: Course; first: boolean; shared: Shared }) {
  const { t } = useI18n()
  const [, navigate] = useLocation()
  const actions = useActions()
  const mine = course.id ? inside(shared.files, course.id).filter((f) => f.path !== course.path) : []
  const on = shared.shown === course.path
  const open = shared.folds[course.id] ?? (first || on || mine.some((f) => f.path === shared.shown))
  const Chevron = open ? ChevronDown : ChevronRight
  const left = course.exam ? daysUntil(course.exam, new Date()) : -1
  return (
    <>
      <Row
        folder={course.id}
        items={[
          { label: t("newNote"), icon: Plus, run: () => void actions.newNote(course.id) },
          { label: t("review"), icon: Cards, run: () => navigate(`/review?course=${encodeURIComponent(course.id)}`) },
          { label: t("courseSettings"), icon: SlidersHorizontal, run: () => navigate(`/courses?course=${encodeURIComponent(course.id)}`) },
          !!course.id && { label: t("rename"), icon: Pencil, run: () => void actions.renameFolder(course.id, course) },
        ]}
      >
        <Link href={notePath(course.path)} title={course.path} aria-current={on ? "page" : undefined} className={`nav${on ? " on" : ""}`} onClick={() => shared.fold(course.id, on ? !open : true)}>
          <span className="icon" />
          <span className="cut">{course.title}</span>
          {left >= 0 && <small>{left ? t("days", { n: left }) : t("examToday")}</small>}
        </Link>
        <button className="fold" aria-label={`${course.title}: ${t("expand")}`} aria-expanded={open} onClick={() => shared.fold(course.id, !open)}>
          <GraduationCap className="icon" />
          <Chevron className="icon" />
        </button>
      </Row>
      {open && <Files dir={course.id} files={mine} depth={0} shared={shared} />}
    </>
  )
}

function Group({ title, href, add, addLabel, folder }: { title: string; href?: string; add?: () => void; addLabel?: string; folder?: string }) {
  const { moveInto } = useActions()
  return (
    <div
      className="with lab"
      onDragOver={(e) => folder !== undefined && e.dataTransfer.types.includes(DRAGGED) && e.preventDefault()}
      onDrop={(e) => folder !== undefined && e.dataTransfer.getData(DRAGGED) && void moveInto(e.dataTransfer.getData(DRAGGED), folder)}
    >
      {href ? <Link href={href}>{title}</Link> : title}
      {add && (
        <button className="more show" aria-label={addLabel} title={addLabel} onClick={add}>
          <Plus className="icon" />
        </button>
      )}
    </div>
  )
}

export function Sidebar({ onSearch }: { onSearch: () => void }) {
  const { t } = useI18n()
  const { files: all, courses, due, pins } = useVault()
  const [location] = useLocation()
  const actions = useActions()
  const [tags, setTags] = useState<{ tag: string; count: number }[]>([])
  useTabs()
  const { file: shown } = parse(tabs.href)
  const { folds, fold } = useFolds()
  const files = useMemo(() => all.filter((f) => f.kind !== "asset").sort(byPath), [all])
  const shared = { files, folds, fold, shown }
  // The next exam comes first, courses without one follow.
  const next = (c: Course) => (c.exam && daysUntil(c.exam, new Date()) >= 0 ? daysUntil(c.exam, new Date()) : 1e6)
  const sorted = [...courses].sort((a, b) => next(a) - next(b) || byPath(a, b))
  const rest = files.filter((f) => f.path !== "Inbox.md" && !courses.some((c) => f.path === c.path || (c.id && f.path.startsWith(`${c.id}/`))))
  const inbox = files.find((f) => f.path === "Inbox.md")

  useEffect(() => {
    api.tags().then(setTags, () => {})
  }, [all])

  const page = (href: string, Icon: LucideIcon, title: string, count = 0) => {
    const on = location === href
    return (
      <Link href={href} className={`nav${on ? " on" : ""}`} aria-current={on ? "page" : undefined}>
        <Icon className="icon" />
        {title}
        {count > 0 && <small>{count}</small>}
      </Link>
    )
  }
  const showTags = folds["#"] ?? location.startsWith("/tag/")

  return (
    <aside className="side" aria-label={t("menu")}>
      <Link href="/" className="brand">
        <Mark />
        {APP_NAME}
      </Link>
      <button className="search" onClick={onSearch}>
        <Search className="icon" />
        {t("search")}
        <kbd>{/Mac|iP/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      {page("/", House, t("today"))}
      {page("/review", Cards, t("review"), due)}
      {page("/plan", Calendar, t("planner"))}

      <div className="side-list">
      {pins.length > 0 && <Group title={t("pinned")} />}
      {pins.map((p) => (
        <FileRow key={p} file={files.find((f) => f.path === p) ?? { path: p, kind: "note", title: titleOf(files, p), mtime: 0, size: 0 }} icon={Pin} shared={shared} />
      ))}

      <Group title={t("courses")} href="/courses" add={() => void actions.newCourse()} addLabel={t("newCourse")} />
      {sorted.map((c, i) => (
        <CourseRow key={c.path} course={c} first={i === 0} shared={shared} />
      ))}

      <Group title={t("notes")} add={() => void actions.newNote()} addLabel={t("newNote")} folder="" />
      {inbox && <FileRow file={inbox} icon={FileText} shared={shared} />}
      <button className="nav" onClick={() => void actions.today()}>
        <FileText className="icon" />
        {t("todayNote")}
      </button>
      <Files dir="" files={rest} depth={0} top shared={shared} />
      {tags.length > 0 && (
        <button className="nav" aria-expanded={showTags} onClick={() => fold("#", !showTags)}>
          <Hash className="icon" />
          {t("tags")}
        </button>
      )}
      {showTags &&
        tags.map(({ tag, count }) => {
          const href = `/tag/${encodeURIComponent(tag)}`
          const on = location === href
          return (
            <Link key={tag} href={href} className={`nav sub${on ? " on" : ""}`} aria-current={on ? "page" : undefined}>
              <span className="cut">{tag}</span>
              <small>{count}</small>
            </Link>
          )
        })}
      </div>

      <div className="foot">
        {page("/settings", SlidersHorizontal, t("settings"))}
      </div>
    </aside>
  )
}
