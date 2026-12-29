import { APP_NAME, type Course, type FileInfo } from "@fermate/core"
import { BookOpenText, Calendar, ChevronLeft, ChevronRight, Columns2, Ellipsis, FileText, Folder, FolderInput, GraduationCap, Hash, House, type LucideIcon, Pencil, Pin, PinOff, Plus, Search, SlidersHorizontal, Trash2 } from "lucide-react"
import { type CSSProperties, type DragEvent, type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Link, useLocation } from "wouter"
import { useActions } from "../lib/actions"
import { base } from "../lib/base"
import { endDemo, isDemo, isFramed } from "../lib/demo"
import { type Menu, openMenu, openSettings } from "../lib/dialog"
import { byExam } from "../lib/exam"
import { useI18n } from "../lib/i18n"
import { keep } from "../lib/keep"
import { folds } from "../lib/motion"
import { parse, useNav } from "../lib/nav"
import { byPath, coursePath, fileHref, folderOf, nameOf, titleOf, useVault } from "../lib/vault"
import { Flip } from "./Flip"
import { Mark } from "./Mark"
import { keyWords } from "./Shortcuts"
import { Thumb } from "./Thumb"
import { Cards } from "./icons"

const TREE = `fermate.tree${base}`
const DRAGGED = "text/fermate-path"

/** Folds that the user has set, by path. The others open with the note that is shown. */
function useFolds() {
  const [set, setSet] = useState<Record<string, boolean>>(() => JSON.parse(localStorage.getItem(TREE) ?? "{}"))
  useEffect(() => keep(TREE, JSON.stringify(set)), [set])
  return { set, fold: (path: string, open: boolean) => setSet((f) => ({ ...f, [path]: open })) }
}

interface Shared extends ReturnType<typeof useFolds> {
  shown?: string
}

/** What lies below a row. It is in the page only while it can be seen. */
function Kids({ open, children }: { open: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const was = useRef(open)
  const [there, setThere] = useState(open)
  if (open && !there) setThere(true)
  useLayoutEffect(() => {
    if (was.current === open || !ref.current) return
    was.current = open
    folds(ref.current, open, () => !open && setThere(false))
  }, [open])
  return (
    (open || there) && (
      <div ref={ref} className="kids">
        {children}
      </div>
    )
  )
}

interface RowProps {
  id: string
  /** What its menu is for. */
  name?: string
  /** The page of this row is shown, or it is folded and what is shown lies in it. */
  on?: boolean
  /** Takes notes that are dropped on it. */
  folder?: string
  items?: Menu["items"]
  fold?: { open: boolean; name: string; toggle: () => void }
  children: ReactNode
}

function Row({ id, name, on, folder, items, fold, children }: RowProps) {
  const { t } = useI18n()
  const { moveInto } = useActions()
  const [over, setOver] = useState(false)
  const drop = folder !== undefined && {
    onDragOver: (e: DragEvent) => e.dataTransfer.types.includes(DRAGGED) && (e.preventDefault(), setOver(true)),
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      setOver(false)
      const path = e.dataTransfer.getData(DRAGGED)
      if (path) void moveInto(path, folder)
    },
  }
  const open = items && ((e: MouseEvent) => openMenu(e, items))
  return (
    <div data-flip={id} className={`item${fold ? " has-fold" : ""}${over ? " drop" : ""}`} onContextMenu={open} {...drop}>
      {on && <Thumb group="sidebar" />}
      {children}
      {items && (
        <button className="more" aria-label={`${t("more")}: ${name}`} aria-haspopup="menu" onClick={open}>
          <Ellipsis className="icon" />
        </button>
      )}
      {fold && (
        <button className="fold" aria-label={`${fold.name}: ${t("expand")}`} aria-expanded={fold.open} onClick={fold.toggle}>
          <ChevronRight className="icon" />
        </button>
      )}
    </div>
  )
}

const depthOf = (depth = 0) => ({ "--depth": depth }) as CSSProperties

function FileRow({ file, depth, icon: Icon, shared: { shown }, list = "" }: { file: FileInfo; depth?: number; icon?: LucideIcon; shared: Shared; list?: string }) {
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
      id={list + file.path}
      name={nameOf(file.path)}
      on={on}
      items={[
        !!shown && !on && { label: t("openSideShort"), icon: Columns2, run: () => setSide(file.path) },
        note && { label: pinned ? t("unpin") : t("pin"), icon: pinned ? PinOff : Pin, run: () => togglePin(file.path) },
        note && { label: t("rename"), icon: Pencil, run: () => void actions.rename(file.path) },
        { label: t("move"), icon: FolderInput, run: () => void actions.move(file.path) },
        note && "line",
        note && { label: t("delete"), icon: Trash2, danger: true, run: () => void actions.remove(file.path) },
      ]}
    >
      <Link href={fileHref(file)} title={file.path} aria-current={on ? "page" : undefined} className={`nav${on ? " on" : ""}${Icon ? "" : " sub"}`} style={depthOf(depth)} draggable onDragStart={(e: DragEvent) => e.dataTransfer.setData(DRAGGED, file.path)}>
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
      {dirs.map((name) => (
        <FolderRow key={name} dir={dir ? `${dir}/${name}` : name} files={rest} depth={depth} top={top} shared={shared} />
      ))}
      {own.map((f) => (
        <FileRow key={f.path} file={f} depth={depth} icon={top ? (f.kind === "pdf" ? BookOpenText : FileText) : undefined} shared={shared} />
      ))}
    </>
  )
}

function FolderRow({ dir, files, depth, top, shared }: { dir: string; files: FileInfo[]; depth: number; top?: boolean; shared: Shared }) {
  const { t } = useI18n()
  const actions = useActions()
  const holds = !!shared.shown?.startsWith(`${dir}/`)
  const open = shared.set[dir] ?? holds
  const toggle = () => shared.fold(dir, !open)
  return (
    <>
      <Row
        id={`${dir}/`}
        name={nameOf(dir)}
        folder={dir}
        on={holds && !open}
        fold={{ open, name: nameOf(dir), toggle }}
        items={[
          { label: t("newNote"), icon: Plus, run: () => void actions.newNote(dir) },
          { label: t("rename"), icon: Pencil, run: () => void actions.renameFolder(dir) },
        ]}
      >
        <button className={`nav${top ? "" : " sub"}`} style={depthOf(depth)} aria-expanded={open} onClick={toggle}>
          <Folder className="icon" />
          <span className="cut">{nameOf(dir)}</span>
        </button>
      </Row>
      <Kids open={open}>
        <Files dir={dir} files={inside(files, dir)} depth={top ? 0 : depth + 1} shared={shared} />
      </Kids>
    </>
  )
}

function CourseRow({ course, files, first, shared }: { course: Course; files: FileInfo[]; first: boolean; shared: Shared }) {
  const { t } = useI18n()
  const [, navigate] = useLocation()
  const actions = useActions()
  const mine = course.id ? inside(files, course.id).filter((f) => f.path !== course.path) : []
  const { path, params } = parse(useNav().href)
  const on = shared.shown === course.path || (path === "/courses" && params.get("course") === course.id)
  const holds = mine.some((f) => f.path === shared.shown)
  const open = shared.set[course.id] ?? (first || on || holds)
  return (
    <>
      <Row
        id={`${course.id}/`}
        name={course.title}
        folder={course.id}
        on={on || (holds && !open)}
        fold={mine.length ? { open, name: course.title, toggle: () => shared.fold(course.id, !open) } : undefined}
        items={[
          { label: t("newNote"), icon: Plus, run: () => void actions.newNote(course.id) },
          { label: t("review"), icon: Cards, run: () => navigate(`/review?course=${encodeURIComponent(course.id)}`) },
          { label: t("courseSettings"), icon: SlidersHorizontal, run: () => navigate(coursePath(course.id, true)) },
          !!course.id && { label: t("rename"), icon: Pencil, run: () => void actions.renameFolder(course.id, course) },
        ]}
      >
        <Link href={coursePath(course.id)} title={course.path} aria-current={on ? "page" : undefined} className={`nav${on ? " on" : ""}`} onClick={() => shared.fold(course.id, true)}>
          <GraduationCap className="icon" />
          <span className="cut">{course.title}</span>
        </Link>
      </Row>
      <Kids open={open}>
        <Files dir={course.id} files={mine} depth={0} shared={shared} />
      </Kids>
    </>
  )
}

export function Sidebar({ onSearch }: { onSearch: () => void }) {
  const { t, lang } = useI18n()
  const { files: all, courses, tags, due, pins } = useVault()
  const [location] = useLocation()
  const actions = useActions()
  const { file: shown } = parse(useNav().href)
  const { set, fold } = useFolds()
  const files = useMemo(() => all.filter((f) => f.kind !== "asset").sort(byPath), [all])
  // Its rows slide only when there are others or they have another order.
  const order = useMemo(() => [...files.map((f) => f.path), ...pins].join("\n"), [files, pins])
  const shared = { set, fold, shown }
  const rest = files.filter((f) => !courses.some((c) => f.path === c.path || (c.id && f.path.startsWith(`${c.id}/`))))

  // What is open can be seen in a long list too, once the folders have opened.
  const side = useRef<HTMLDivElement>(null)
  const isEmpty = !files.length
  useEffect(() => {
    const list = side.current!.querySelector(".tree")!
    let isOver = false
    void Promise.allSettled(list.getAnimations({ subtree: true }).map((a) => a.finished)).then(() => {
      const { top, bottom } = list.getBoundingClientRect()
      const rows = [...list.querySelectorAll("[aria-current=page]")].map((el) => el.getBoundingClientRect())
      // A pinned note has a second row, and one of them is enough.
      const row = rows.at(-1)
      if (isOver || !row || rows.some((r) => r.top >= top && r.bottom <= bottom)) return
      list.scrollTop += Math.min(0, row.top - 8 - top) || Math.max(0, row.bottom + 8 - bottom)
    })
    return () => void (isOver = true)
  }, [shown, isEmpty])

  const page = (href: string, Icon: LucideIcon | null, title: string, count = 0, on = location === href) => {
    return (
      <Row key={href} id={href} on={on}>
        <Link href={href} className={`nav${on ? " on" : ""}${Icon ? "" : " sub"}`} aria-current={on ? "page" : undefined}>
          {Icon && <Icon className="icon" />}
          <span className="cut">{title}</span>
          {count > 0 && <small>{count}</small>}
        </Link>
      </Row>
    )
  }
  const showTags = set["#"] ?? location.startsWith("/tag/")
  const toggleTags = () => fold("#", !showTags)

  return (
    <aside className="side" aria-label={t("menu")}>
      <div ref={side} className="side-in">
        <Link href="/" className="brand">
          <Mark />
          {APP_NAME}
        </Link>
        <button className="search" onClick={onSearch}>
          <Search className="icon" />
          {t("search")}
          <kbd>{keyWords("⌘K", lang)}</kbd>
        </button>
        <Flip of={order} className="tree">
          {page("/", House, t("today"), 0, location === "/" || location === "/plan")}
          {page("/review", Cards, t("review"), due)}

          {pins.length > 0 && <div className="lab">{t("pinned")}</div>}
          {pins.map((p) => (
            <FileRow key={p} file={files.find((f) => f.path === p) ?? { path: p, kind: "note", title: titleOf(files, p), mtime: 0, size: 0, cards: 0 }} icon={Pin} shared={shared} list="pin " />
          ))}

          <div className="lab">
            {t("notes")}
            <button
              className="more"
              aria-label={t("new")}
              aria-haspopup="menu"
              onClick={(e) =>
                openMenu(e, [
                  { label: t("newNote"), icon: Pencil, run: () => void actions.newNote() },
                  { label: t("newCourse"), icon: GraduationCap, run: () => void actions.newCourse() },
                  { label: t("daily"), icon: Calendar, run: () => void actions.today() },
                ])
              }
            >
              <Plus className="icon" />
            </button>
          </div>
          {[...courses].sort(byExam).map((c, i) => (
            <CourseRow key={c.path} course={c} files={files} first={i === 0} shared={shared} />
          ))}
          <Files dir="" files={rest} depth={0} top shared={shared} />
          {tags.length > 0 && (
            <>
              <Row id="#" fold={{ open: showTags, name: t("tags"), toggle: toggleTags }}>
                <button className="nav" aria-expanded={showTags} onClick={toggleTags}>
                  <Hash className="icon" />
                  <span className="cut">{t("tags")}</span>
                </button>
              </Row>
              <Kids open={showTags}>{tags.map(({ tag, count }) => page(`/tag/${encodeURIComponent(tag)}`, null, tag, count))}</Kids>
            </>
          )}
        </Flip>
        <button className="nav" aria-haspopup="dialog" onClick={openSettings}>
          <SlidersHorizontal className="icon" />
          <span className="cut">{t("settings")}</span>
        </button>
        {isDemo && !isFramed && (
          <button className="nav" onClick={endDemo}>
            <ChevronLeft className="icon" />
            <span className="cut">{t("endDemo")}</span>
          </button>
        )}
      </div>
    </aside>
  )
}
