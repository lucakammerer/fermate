import type { FileInfo } from "@gyrus/core"
import { Menu, Search, X } from "lucide-react"
import { lazy, Suspense, useEffect, useMemo, useState, type DragEvent, type ReactNode } from "react"
import { Link, useLocation } from "wouter"
import { api } from "../lib/api"
import { follow } from "../lib/drafts"
import { useI18n } from "../lib/i18n"
import { useTheme } from "../lib/theme"
import { fileHref, notePath, useVault } from "../lib/vault"

const SideNote = lazy(() => import("../pages/Note").then((m) => ({ default: m.Note })))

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
const label = (f: FileInfo) => f.path.split("/").pop()!.replace(/\.md$/i, "")

function useMove() {
  const { refresh } = useVault()
  return (e: DragEvent, folder: string) => {
    const from = e.dataTransfer.getData("text/gyrus-path")
    if (!from) return
    e.preventDefault()
    const to = folder ? `${folder}/${from.split("/").pop()}` : from.split("/").pop()!
    if (to === from) return
    void api.rename(from, to).then(
      (r) => {
        refresh()
        follow((path) => (path === from ? r.path : undefined))
      },
      (err: Error) => alert(err.message),
    )
  }
}

function TreeView({ tree, depth, onNavigate }: { tree: Tree; depth: number; onNavigate: () => void }) {
  const { t } = useI18n()
  const [location, navigate] = useLocation()
  const { refresh } = useVault()
  const move = useMove()
  const [over, setOver] = useState("")
  const [open, setOpen] = useState<Record<string, boolean>>(() => JSON.parse(localStorage.getItem("gyrus.tree") ?? "{}"))
  const toggle = (p: string) =>
    setOpen((o) => {
      const n = { ...o, [p]: !(o[p] ?? true) }
      localStorage.setItem("gyrus.tree", JSON.stringify(n))
      return n
    })
  const newIn = async (dir: string) => {
    const name = prompt(t("noteName"))?.trim()
    if (!name) return
    const r = await api.create(`${dir}/${name.replace(/\.md$/i, "")}`, `# ${name}\n\n`).catch((e: Error) => (alert(e.message), null))
    if (!r) return
    refresh()
    navigate(notePath(r.path))
    onNavigate()
  }
  const renameDir = async (dir: string) => {
    const to = prompt(t("renamePrompt"), dir)?.trim()
    if (!to || to === dir) return
    const r = await api.renameFolder(dir, to).catch((e: Error) => (alert(e.message), null))
    refresh()
    if (!r) return
    // `x/A.md` also ends like `A.md`, but is longer.
    const places = r.moved.toSorted((a, b) => a.length - b.length)
    follow((path) => (path.startsWith(`${dir}/`) ? places.find((p) => p.endsWith(path.slice(dir.length))) : undefined))
  }
  const indent = { paddingLeft: `${1.25 + depth * 0.9}rem` }

  return (
    <ul>
      {tree.files
        .slice()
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
                style={indent}
                className={`flex items-baseline gap-2 border-l-2 py-[3px] pr-4 text-[15px] leading-snug ${active ? "border-signal text-fg" : "border-transparent text-fg/75 hover:text-fg"}`}
              >
                <span className="truncate">{isCourse(f) ? t("overview") : label(f)}</span>
                {f.kind === "pdf" && <span className="text-[12px] text-muted">PDF</span>}
              </Link>
            </li>
          )
        })}
      {[...tree.dirs.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((d) => {
          const isOpen = open[d.path] ?? true
          return (
            <li key={d.path} className={depth === 0 ? "mt-4" : "mt-1"}>
              <div
                onDragOver={(e) => (e.preventDefault(), setOver(d.path))}
                onDragLeave={() => setOver("")}
                onDrop={(e) => (setOver(""), move(e, d.path))}
                className={`group flex items-baseline pr-3 ${over === d.path ? "bg-wash" : ""}`}
              >
                <button onClick={() => toggle(d.path)} style={indent} className="min-w-0 flex-1 truncate py-[3px] text-left text-[14px] font-[650] text-muted [font-stretch:112%] hover:text-fg" aria-expanded={isOpen}>
                  {d.name}
                  {!isOpen && <span className="ml-1.5 font-normal">…</span>}
                </button>
                <span className="hidden gap-2.5 text-[13px] text-muted group-hover:flex">
                  <button onClick={() => void newIn(d.path)} className="hover:text-signal" title={t("newNote")}>
                    {t("add")}
                  </button>
                  <button onClick={() => void renameDir(d.path)} className="hover:text-signal" title={t("rename")}>
                    {t("renameShort")}
                  </button>
                </span>
              </div>
              {isOpen && <TreeView tree={d} depth={depth + 1} onNavigate={onNavigate} />}
            </li>
          )
        })}
    </ul>
  )
}

function NavLink({ href, children, count, onNavigate }: { href: string; children: ReactNode; count?: number; onNavigate: () => void }) {
  const [location] = useLocation()
  const active = href === "/" ? location === "/" : location.startsWith(href)
  return (
    <Link href={href} onClick={onNavigate} className={`flex items-baseline justify-between border-l-2 px-5 py-1 text-[16px] ${active ? "border-signal text-fg" : "border-transparent text-fg/75 hover:text-fg"}`}>
      {children}
      {count ? <span className="text-[14px] tabular-nums text-muted">{count}</span> : null}
    </Link>
  )
}

export function Layout({ children, onSearch }: { children: ReactNode; onSearch: () => void }) {
  const { t, toggle } = useI18n()
  const [theme, toggleTheme] = useTheme()
  const { files, due, refresh, pins, side } = useVault()
  const [, navigate] = useLocation()
  const move = useMove()
  const [menu, setMenu] = useState(false)
  const [tags, setTags] = useState<{ tag: string; count: number }[]>([])
  const [showTags, setShowTags] = useState(false)
  const tree = useMemo(() => buildTree(files), [files])
  const close = () => setMenu(false)

  useEffect(() => {
    if (showTags) api.tags().then(setTags, () => {})
  }, [showTags, files])

  const today = async () => {
    const r = await api.daily()
    refresh()
    navigate(notePath(r.path))
    close()
  }

  const newNote = async () => {
    const name = prompt(t("noteName"))?.trim()
    if (!name) return
    const r = await api.create(name.replace(/\.md$/i, ""), `# ${name.split("/").pop()}\n\n`).catch((e: Error) => (alert(e.message), null))
    if (!r) return
    refresh()
    navigate(notePath(r.path))
    close()
  }

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex items-start justify-between px-5 pb-6 pt-6">
        <Link href="/" onClick={close} className="display text-[30px]">
          Gyrus
        </Link>
        <button className="md:hidden" onClick={close} aria-label={t("close")}>
          <X size={20} />
        </button>
      </div>
      <button onClick={onSearch} className="mx-5 mb-6 flex items-baseline justify-between border-b border-line pb-1.5 text-left text-[15px] text-muted hover:border-fg hover:text-fg">
        {t("search")}
        <kbd className="font-sans text-[12px]">⌘K</kbd>
      </button>
      <nav>
        <NavLink href="/" onNavigate={close}>
          {t("today")}
        </NavLink>
        <NavLink href="/review" count={due} onNavigate={close}>
          {t("review")}
        </NavLink>
        <NavLink href="/courses" onNavigate={close}>
          {t("courses")}
        </NavLink>
        <NavLink href="/plan" onNavigate={close}>
          {t("planner")}
        </NavLink>
      </nav>

      <div className="mt-8 min-h-0 flex-1 overflow-y-auto pb-6">
        {pins.length > 0 && (
          <div className="mb-6">
            <div className="label px-5 pb-1">{t("pinned")}</div>
            <ul>
              {pins.map((p) => (
                <li key={p}>
                  <Link href={notePath(p)} onClick={close} className="block truncate px-5 py-[3px] text-[15px] text-fg/75 hover:text-fg">
                    {p.split("/").pop()!.replace(/\.md$/i, "")}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex items-baseline justify-between px-5 pb-1" onDragOver={(e) => e.preventDefault()} onDrop={(e) => move(e, "")}>
          <span className="label">{t("notes")}</span>
          <span className="flex gap-3 text-[13px] text-muted">
            <button onClick={() => void today()} className="hover:text-signal">
              {t("todayNote")}
            </button>
            <button onClick={() => void newNote()} className="hover:text-signal">
              {t("add")}
            </button>
          </span>
        </div>
        {files.length ? <TreeView tree={tree} depth={0} onNavigate={close} /> : <p className="px-5 text-[15px] text-muted">{t("noFiles")}</p>}
        <button onClick={() => setShowTags((v) => !v)} className="label mt-8 block px-5 pb-1 text-left hover:text-fg" aria-expanded={showTags}>
          {t("tags")}
          {!showTags && <span className="ml-1.5 font-normal">…</span>}
        </button>
        {showTags && (
          <ul>
            {tags.map((tg) => (
              <li key={tg.tag}>
                <Link href={`/tag/${encodeURIComponent(tg.tag)}`} onClick={close} className="flex items-baseline justify-between px-5 py-[3px] text-[15px] text-fg/75 hover:text-fg">
                  <span className="truncate">#{tg.tag}</span>
                  <span className="text-[13px] tabular-nums text-muted">{tg.count}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex gap-5 px-5 py-4 text-[13px] text-muted">
        <button onClick={toggleTheme} className="hover:text-fg" aria-label={t("toggleTheme")}>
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
      <aside className="hidden w-[17rem] shrink-0 border-r border-line md:block">{sidebar}</aside>
      {menu && <aside className="fixed inset-0 z-40 bg-bg md:hidden">{sidebar}</aside>}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b border-line px-5 py-3 md:hidden">
          <button onClick={() => setMenu(true)} aria-label={t("menu")}>
            <Menu size={20} />
          </button>
          <Link href="/" className="display text-[24px]">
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
