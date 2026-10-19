import type { FileInfo } from "@gyrus/core"
import { BookOpen, CalendarRange, ChevronRight, FileText, GraduationCap, LayoutGrid, Layers, Menu, Moon, Plus, Search, Sun, X } from "lucide-react"
import { useMemo, useState, type ReactNode } from "react"
import { Link, useLocation } from "wouter"
import { api } from "../lib/api"
import { useI18n } from "../lib/i18n"
import { useTheme } from "../lib/theme"
import { fileHref, notePath, useVault } from "../lib/vault"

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
              <button onClick={() => toggle(d.path)} style={pad} className="flex w-full items-center gap-1.5 py-[3px] pr-3 text-left text-[14px] text-muted hover:text-fg">
                <ChevronRight size={13} className={`shrink-0 transition-transform ${isOpen ? "rotate-90" : ""}`} />
                <span className="truncate font-[620] [font-stretch:108%]">{d.name}</span>
              </button>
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
  const { files, due, refresh } = useVault()
  const [, navigate] = useLocation()
  const [menu, setMenu] = useState(false)
  const tree = useMemo(() => buildTree(files), [files])
  const close = () => setMenu(false)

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
      </nav>
      <div className="mt-6 flex items-center justify-between border-t border-line px-4 pb-1 pt-3">
        <span className="label">{t("notes")}</span>
        <button onClick={newNote} aria-label={t("newNote")} title={t("newNote")} className="text-muted hover:text-signal">
          <Plus size={16} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">{files.length ? <TreeView tree={tree} depth={0} onNavigate={close} /> : <p className="px-4 text-[14px] text-muted">{t("noFiles")}</p>}</div>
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
    </div>
  )
}
