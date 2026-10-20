import type { FileInfo } from "@gyrus/core"
import { BookOpen, CalendarDays, CalendarRange, ChevronRight, FileText, GraduationCap, Hash, LayoutGrid, Layers, Menu, Moon, Pencil, Pin, Plus, Search, Sun, X } from "lucide-react"
import { lazy, Suspense, useEffect, useMemo, useState, type DragEvent, type ReactNode } from "react"
import { Link, useLocation } from "wouter"
import { api } from "../lib/api"
import { useI18n } from "../lib/i18n"
import { useTheme } from "../lib/theme"
import { fileHref, notePath, useVault } from "../lib/vault"

const SideNote = lazy(() => import("../pages/Note").then((m) => ({ default: m.Note })))

function useMove() {
  const { refresh, side, setSide } = useVault()
  const [, navigate] = useLocation()
  const [location] = useLocation()
  return (e: DragEvent, folder: string) => {
    const from = e.dataTransfer.getData("text/gyrus-path")
    if (!from) return
    e.preventDefault()
    const name = from.split("/").pop()!
    const to = folder ? `${folder}/${name}` : name
    if (to === from) return
    void api.rename(from, to).then(
      (r) => {
        refresh()
        if (side === from) setSide(r.path)
        if (decodeURI(location) === decodeURI(notePath(from))) navigate(notePath(r.path), { replace: true })
      },
      (err: Error) => alert(err.message),
    )
  }
}

interface Tree {
  name: string
  path: string
  dirs: Map<string, Tree>
  files: FileInfo[]
}

function buildTree(files: FileInfo[]): Tree {
  const root: Tree = { name: "", path: "", dirs: new Map(), files: [] }
  for (const f of files) {
    if (f.kind === "asset") continue
    const parts = f.path.split("/")
    let node = root
    for (const p of parts.slice(0, -1)) {
      if (!node.dirs.has(p)) node.dirs.set(p, { name: p, path: node.path ? `${node.path}/${p}` : p, dirs: new Map(), files: [] })
      node = node.dirs.get(p)!
    }
    node.files.push(f)
  }
  return root
}

const isCourse = (f: FileInfo) => f.path === "course.md" || f.path.endsWith("/course.md")
const label = (f: FileInfo) => (f.kind === "note" ? f.path.split("/").pop()!.replace(/\.md$/i, "") : f.path.split("/").pop()!)

function TreeView({ tree, depth, onNavigate }: { tree: Tree; depth: number; onNavigate: () => void }) {
  const { t } = useI18n()
  const [location] = useLocation()
  const move = useMove()
  const [over, setOver] = useState("")
  const { refresh } = useVault()
  const [, navigate] = useLocation()
  const newIn = async (dir: string) => {
    const name = prompt(t("noteName"))?.trim()
    if (!name) return
    const r = await api.create(`${dir}/${name.replace(/\.md$/i, "")}`, `# ${name}\n\n`)
    refresh()
    navigate(notePath(r.path))
    onNavigate()
  }
  const renameDir = async (dir: string) => {
    const to = prompt(t("renamePrompt"), dir)?.trim()
    if (!to || to === dir) return
    await api.renameFolder(dir, to).catch((e: Error) => alert(e.message))
    refresh()
  }
  const [open, setOpen] = useState<Record<string, boolean>>(() => JSON.parse(localStorage.getItem("gyrus.tree") ?? "{}"))
  const toggle = (p: string) =>
    setOpen((o) => {
      const n = { ...o, [p]: !(o[p] ?? true) }
      localStorage.setItem("gyrus.tree", JSON.stringify(n))
      return n
    })
  const pad = { paddingLeft: `${0.75 + depth * 0.85}rem` }
  return (
    <ul>
      {[...tree.dirs.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((d) => {
          const isOpen = open[d.path] ?? true
          return (
            <li key={d.path}>
              <div
                onDragOver={(e) => (e.preventDefault(), setOver(d.path))}
                onDragLeave={() => setOver("")}
                onDrop={(e) => (setOver(""), move(e, d.path))}
                className={`group flex items-center pr-2 ${over === d.path ? "bg-wash text-signal" : "text-muted"}`}
              >
                <button onClick={() => toggle(d.path)} style={pad} className="flex min-w-0 flex-1 items-center gap-1.5 py-[3px] text-left text-[14px] hover:text-fg">
                  <ChevronRight size={13} className={`shrink-0 transition-transform ${isOpen ? "rotate-90" : ""}`} />
                  <span className="truncate font-[620] [font-stretch:108%]">{d.name}</span>
                </button>
                <button onClick={() => void newIn(d.path)} title={t("newNote")} aria-label={t("newNote")} className="hidden p-0.5 hover:text-signal group-hover:block">
                  <Plus size={13} />
                </button>
                <button onClick={() => void renameDir(d.path)} title={t("rename")} aria-label={t("rename")} className="hidden p-0.5 hover:text-signal group-hover:block">
                  <Pencil size={12} />
                </button>
              </div>
              {isOpen && <TreeView tree={d} depth={depth + 1} onNavigate={onNavigate} />}
            </li>
          )
        })}
      {tree.files
        .sort((a, b) => Number(isCourse(b)) - Number(isCourse(a)) || label(a).localeCompare(label(b)))
        .map((f) => {
          const href = fileHref(f)
          const active = decodeURI(location) === decodeURI(href)
          return (
            <li key={f.path}>
              <Link
                href={href}
                onClick={onNavigate}
                draggable
                onDragStart={(e: DragEvent) => e.dataTransfer.setData("text/gyrus-path", f.path)}
                style={pad}
                className={`flex items-center gap-1.5 border-l-2 py-[3px] pr-3 text-[14px] ${active ? "border-signal text-fg" : "border-transparent text-fg/80 hover:text-fg"}`}
              >
                {f.kind === "pdf" ? <BookOpen size={13} className="shrink-0 text-muted" /> : isCourse(f) ? <GraduationCap size={13} className="shrink-0 text-fg" /> : <FileText size={13} className="shrink-0 text-muted" />}
                <span className="truncate">{isCourse(f) ? t("course") : label(f)}</span>
              </Link>
            </li>
          )
        })}
    </ul>
  )
}

function NavLink({ href, icon, children, badge, onNavigate }: { href: string; icon: ReactNode; children: ReactNode; badge?: number; onNavigate: () => void }) {
  const [location] = useLocation()
  const active = href === "/" ? location === "/" : location.startsWith(href)
  return (
    <Link
      href={href}
      onClick={onNavigate}
      className={`flex items-center gap-2.5 border-l-2 px-4 py-1.5 text-[15px] ${active ? "border-signal text-fg" : "border-transparent text-muted hover:text-fg"}`}
    >
      {icon}
      <span className="flex-1">{children}</span>
      {badge ? <span className="tabular-nums text-[13px] text-signal">{badge}</span> : null}
    </Link>
  )
}

export function Layout({ children, onSearch }: { children: ReactNode; onSearch: () => void }) {
  const { t, toggle } = useI18n()
  const [theme, toggleTheme] = useTheme()
  const { files, due, refresh, pins, side } = useVault()
  const move = useMove()
  const [tags, setTags] = useState<{ tag: string; count: number }[]>([])
  const [showTags, setShowTags] = useState(false)
  useEffect(() => {
    if (showTags) api.tags().then(setTags, () => {})
  }, [showTags, files])
  const [, navigate] = useLocation()
  const [menu, setMenu] = useState(false)
  const tree = useMemo(() => buildTree(files), [files])
  const close = () => setMenu(false)

  const today = async () => {
    const r = await api.daily()
    refresh()
    navigate(notePath(r.path))
    close()
  }

  const newNote = async () => {
    const name = prompt(t("noteName"))?.trim()
    if (!name) return
    const r = await api.create(name.replace(/\.md$/i, ""), `# ${name.split("/").pop()}\n\n`)
    refresh()
    navigate(notePath(r.path))
    close()
  }

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-4 pb-4 pt-5">
        <Link href="/" onClick={close} className="display text-[26px] leading-none">
          Gyrus
        </Link>
        <button className="md:hidden" onClick={close} aria-label={t("close")}>
          <X size={20} />
        </button>
      </div>
      <button onClick={onSearch} className="mx-4 mb-4 flex items-center gap-2 border border-line px-2.5 py-1.5 text-left text-[14px] text-muted hover:border-fg/40">
        <Search size={14} />
        <span className="flex-1">{t("search")}</span>
        <kbd className="font-sans text-[12px]">⌘K</kbd>
      </button>
      <nav className="space-y-px">
        <NavLink href="/" icon={<LayoutGrid size={16} />} onNavigate={close}>
          {t("dashboard")}
        </NavLink>
        <NavLink href="/review" icon={<Layers size={16} />} badge={due} onNavigate={close}>
          {t("review")}
        </NavLink>
        <NavLink href="/courses" icon={<GraduationCap size={16} />} onNavigate={close}>
          {t("courses")}
        </NavLink>
        <NavLink href="/plan" icon={<CalendarRange size={16} />} onNavigate={close}>
          {t("planner")}
        </NavLink>
        <button onClick={() => void today()} className="flex w-full items-center gap-2.5 border-l-2 border-transparent px-4 py-1.5 text-left text-[15px] text-muted hover:text-fg">
          <CalendarDays size={16} />
          {t("daily")}
        </button>
      </nav>
      {pins.length > 0 && (
        <div className="mt-6 border-t border-line pt-3">
          <span className="label px-4">{t("pinned")}</span>
          <ul className="mt-1">
            {pins.map((p) => (
              <li key={p}>
                <Link href={notePath(p)} onClick={close} className="flex items-center gap-1.5 px-4 py-[3px] text-[14px] text-fg/80 hover:text-fg">
                  <Pin size={12} className="shrink-0 text-muted" />
                  <span className="truncate">{p.split("/").pop()!.replace(/\.md$/i, "")}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-6 flex items-center justify-between border-t border-line px-4 pb-1 pt-3" onDragOver={(e) => e.preventDefault()} onDrop={(e) => move(e, "")}>
        <span className="label">{t("notes")}</span>
        <button onClick={newNote} aria-label={t("newNote")} title={t("newNote")} className="text-muted hover:text-signal">
          <Plus size={16} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        {files.length ? <TreeView tree={tree} depth={0} onNavigate={close} /> : <p className="px-4 text-[14px] text-muted">{t("noFiles")}</p>}
        <button onClick={() => setShowTags((v) => !v)} className="mt-4 flex w-full items-center gap-1.5 border-t border-line px-4 pb-1 pt-3 text-left">
          <ChevronRight size={13} className={`text-muted transition-transform ${showTags ? "rotate-90" : ""}`} />
          <span className="label">{t("tags")}</span>
        </button>
        {showTags && (
          <ul>
            {tags.map((tg) => (
              <li key={tg.tag}>
                <Link href={`/tag/${encodeURIComponent(tg.tag)}`} onClick={close} className="flex items-center gap-1.5 px-4 py-[3px] text-[14px] text-fg/80 hover:text-fg">
                  <Hash size={12} className="shrink-0 text-muted" />
                  <span className="flex-1 truncate">{tg.tag}</span>
                  <span className="text-[12px] tabular-nums text-muted">{tg.count}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex items-center gap-4 border-t border-line px-4 py-3 text-[14px] text-muted">
        <button onClick={toggleTheme} className="flex items-center gap-1.5 hover:text-fg" aria-label={t("toggleTheme")}>
          {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
          {theme === "dark" ? t("light") : t("dark")}
        </button>
        <button onClick={toggle} className="hover:text-fg">
          {t("language")}
        </button>
      </div>
    </div>
  )

  return (
    <div className="flex h-full">
      <aside className="hidden w-64 shrink-0 border-r border-line md:block">{sidebar}</aside>
      {menu && <aside className="fixed inset-0 z-40 bg-bg md:hidden">{sidebar}</aside>}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b border-line px-4 py-3 md:hidden">
          <button onClick={() => setMenu(true)} aria-label={t("menu")}>
            <Menu size={20} />
          </button>
          <Link href="/" className="display text-[22px] leading-none">
            Gyrus
          </Link>
          <button onClick={onSearch} aria-label={t("search")}>
            <Search size={20} />
          </button>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
      </div>
      {side && (
        <aside data-pane="side" className="fixed inset-0 z-40 overflow-y-auto bg-bg xl:static xl:z-auto xl:w-[30rem] xl:shrink-0 xl:border-l xl:border-line">
          <Suspense fallback={null}>
            <SideNote key={side} path={side} pane="side" />
          </Suspense>
        </aside>
      )}
    </div>
  )
}
