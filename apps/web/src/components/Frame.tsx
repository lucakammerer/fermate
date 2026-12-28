import type { Course } from "@fermate/core"
import { ChevronLeft, ChevronRight, FileText, House, Maximize2, PanelLeft, Pencil, Search, SlidersHorizontal, X } from "lucide-react"
import { type FocusEvent, type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Link, Router, useLocation } from "wouter"
import { useActions } from "../lib/actions"
import { askAhead } from "../lib/api"
import { base } from "../lib/base"
import { openSettings } from "../lib/dialog"
import { toPage } from "../lib/focus"
import { useI18n } from "../lib/i18n"
import { keep } from "../lib/keep"
import { type Left, type Way, copyOf, leave, pageArrives, pageLeaves, play, slides, wasSeen } from "../lib/motion"
import { inside, nav, pageOf, parse, useNav } from "../lib/nav"
import { drafts, takeTitle } from "../lib/unsaved"
import { notePath, pdfPath, titleOf, useVault } from "../lib/vault"
import { BarPlaces } from "./Bar"
import { Note, Pdf } from "./Later"
import { Sidebar } from "./Sidebar"
import { Unsaved } from "./Unsaved"
import { Cards } from "./icons"

/** How long a page may take until it is as long as it was. */
const GROW_MS = 2000
/** Below this the large title of a page has left the view. */
const TITLE_PX = 64

const isFull = (href: string) => parse(href).path === "/review"

/** How deep a page lies: Today, a course, a note in it. */
function depthOf(href: string, courses: Course[]): number {
  const { path, params, file } = parse(href)
  if (file) return courses.some((c) => c.path === file) || !courses.some((c) => c.id && file.startsWith(`${c.id}/`)) ? 2 : 3
  return path.startsWith("/tag/") || path === "/plan" || params.has("course") ? 2 : 1
}

function wayFrom(from: string, to: string, courses: Course[]): Way {
  if (isFull(to)) return "open"
  if (isFull(from)) return "close"
  const step = depthOf(to, courses) - depthOf(from, courses)
  return step > 0 ? "push" : step < 0 ? "pop" : "swap"
}

/** Scrolls to where the page was, as soon as it is long enough, unless somebody scrolls first. */
function returnTo(el: HTMLElement, top: number): () => void {
  const end = performance.now() + GROW_MS
  let frame = 0
  const put = () => {
    el.scrollTop = top
    if (el.scrollTop < top - 1 && performance.now() < end) frame = requestAnimationFrame(put)
  }
  const stop = () => cancelAnimationFrame(frame)
  put()
  const own = ["wheel", "pointerdown", "keydown"]
  for (const type of own) el.addEventListener(type, stop, { passive: true, once: true })
  return stop
}

function Side({ path }: { path: string }) {
  const { t } = useI18n()
  const { files, setSide } = useVault()
  const ref = useRef<HTMLElement>(null)
  const below = nav.file && titleOf(files, nav.file)
  const [at, setAt] = useState<Element | null>(null)
  const [tools, setTools] = useState<Element | null>(null)
  const places = useMemo(() => ({ path: at, tools, side: true }), [at, tools])
  const isPdf = /\.pdf$/i.test(path)
  const Page = isPdf ? Pdf : Note
  useLayoutEffect(() => {
    const el = ref.current!
    if (nav.state.came !== "start") {
      play(el, { transform: "translateX(44px)" }, { transform: "none" }, 480)
      // On the phone it covers the words of the page behind it at once.
      play(el, { opacity: 0 }, { opacity: 1 }, 110, "ease-out")
    }
    return () => {
      if (!wasSeen(el)) return
      const stage = el.parentElement!
      const { left, top, width, height } = el.getBoundingClientRect()
      const from = stage.getBoundingClientRect()
      const copy = copyOf(el)
      Object.assign(copy.style, { position: "absolute", zIndex: "4", left: `${left - from.left}px`, top: `${top - from.top}px`, width: `${width}px`, height: `${height}px` })
      stage.append(copy)
      leave(copy, { opacity: 0, transform: "translateX(44px)" }, 200)
    }
  }, [])
  return (
    <aside ref={ref} className="pane" data-pane="side">
      <div className="topbar">
        <button className="btn bare over" onClick={() => setSide(null)}>
          <ChevronLeft className="icon" />
          <span className="cut">{below || t("back")}</span>
        </button>
        <div ref={setAt} className="path" />
        <div className="tools">
          <div ref={setTools} style={{ display: "contents" }} />
          <Link href={isPdf ? pdfPath(path) : notePath(path)} className="btn bare" aria-label={t("open")} title={t("open")}>
            <Maximize2 className="icon" />
          </Link>
          <button className="btn bare beside" onClick={() => setSide(null)} aria-label={t("close")}>
            <X className="icon" />
          </button>
        </div>
      </div>
      <div className="view" tabIndex={-1}>
        <BarPlaces value={places}>
          <Page path={path} pane="side" />
        </BarPlaces>
      </div>
    </aside>
  )
}

/** Shows one page and moves it when another one comes. The one that leaves is a picture of it. */
function Stage({ side, children }: { side: string | null; children: ReactNode }) {
  const { href, at, came } = useNav()
  const { courses } = useVault()
  const page = pageOf(href)
  const view = useRef<HTMLElement>(null)
  const last = useRef<{ from: string; side: string | null; page?: Left; text?: DOMRect } | null>(null)

  useLayoutEffect(() => {
    nav.leaving = (next) => {
      const el = view.current!
      const from = nav.state.href
      nav.places.set(nav.state.at, el.scrollTop)
      if (next === from) return
      last.current ??= { from, side: nav.beside, text: el.querySelector(".in")?.getBoundingClientRect(), page: pageOf(next) === pageOf(from) ? undefined : pageLeaves(el) }
    }
  }, [])

  const onScroll = () => view.current!.closest(".main")!.classList.toggle("scrolled", view.current!.scrollTop > TITLE_PX)
  useLayoutEffect(() => {
    const before = last.current
    last.current = null
    const el = view.current!
    const isOther = !!before && pageOf(before.from) !== page
    const top = nav.places.get(at) ?? 0
    const stop = came !== "link" || isOther ? returnTo(el, came === "link" ? 0 : top) : undefined
    onScroll()
    if (isOther && came !== "same" && before.page) pageArrives(el, before.page, wayFrom(before.from, href, courses))
    const text = el.querySelector(".in")
    if (before && !isOther && before.side !== side && before.text && text) slides(text, before.text)
    return stop
    // The courses only say where the page has come from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, href])

  // What had the focus is gone with the page before. What somebody opens beside a page gets it.
  const were = useRef({ page, side })
  useEffect(() => {
    const old = were.current
    were.current = { page, side }
    if (old.page !== page) toPage()
    else if (old.side !== side) toPage({ ifLost: !side, beside: !!side })
  }, [page, side])

  return (
    <Router {...inside} base={base}>
      <div className={side ? "stage two" : "stage"}>
        <main key={page} ref={view} className={isFull(href) ? "view full" : "view"} tabIndex={-1} onScroll={onScroll}>
          {children}
          <Unsaved />
        </main>
        {side && <Side key={side} path={side} />}
      </div>
    </Router>
  )
}

function Dock({ onSearch, hidden }: { onSearch: () => void; hidden: boolean }) {
  const { t } = useI18n()
  const [location] = useLocation()
  const isNote = /^\/(notes?|pdf|tag|courses)\b/.test(location)
  const tab = (href: string, icon: ReactNode, name: string, on: boolean) => (
    <Link href={href} className={on ? "on" : ""} aria-current={on ? "page" : undefined}>
      {icon}
      {name}
    </Link>
  )
  return (
    <nav className="dock" aria-label={t("menu")} inert={hidden}>
      {tab("/", <House className="icon" />, t("today"), location === "/" || location === "/plan")}
      {tab("/notes", <FileText className="icon" />, t("notes"), isNote)}
      {tab("/review", <Cards className="icon" />, t("review"), false)}
      <button onClick={onSearch}>
        <Search className="icon" />
        {t("search")}
      </button>
    </nav>
  )
}

/** The frame around the pages: the sidebar, the bar that a page fills with <Bar>, the stage, on the phone the dock. */
export function Frame({ children, onSearch }: { children: ReactNode; onSearch: () => void }) {
  const { t } = useI18n()
  const { href, at, last } = useNav()
  const { files, courses } = useVault()
  const actions = useActions()
  const [wide, setWide] = useState(() => localStorage.getItem("fermate.wide") === "1")
  const [path, setPath] = useState<Element | null>(null)
  const [tools, setTools] = useState<Element | null>(null)
  const places = useMemo(() => ({ path, tools }), [path, tools])
  const full = isFull(href)
  const { file, params } = parse(href)
  /** A new note goes into the course that is shown. */
  const folder = courses.find((c) => c.id && (c.id === params.get("course") || file?.startsWith(`${c.id}/`)))?.id
  useEffect(() => keep("fermate.wide", wide ? "1" : ""), [wide])
  const isKnown = files.length > 0
  useEffect(() => {
    const left = isKnown && takeTitle()
    // The page may be about to ask for the note at its old path.
    if (left) void drafts.load(left.path).then(() => actions.retitled(left.path, left.from, left.now), () => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isKnown])
  useEffect(() => {
    // In a note the same keys zoom into a line.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "." || !(e.metaKey || e.ctrlKey) || e.defaultPrevented) return
      e.preventDefault()
      setWide((w) => !w)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const soon = (e: PointerEvent | FocusEvent) => {
    const link = (e.target as Element).closest<HTMLAnchorElement>("a[href]")
    if (link && !link.target && link.origin === location.origin && link.pathname.startsWith(`${base}/`)) askAhead(link.pathname + link.search)
  }

  return (
    <div id="app" className={wide ? "app wide" : "app"} onPointerOver={soon} onFocus={soon}>
      <div style={{ display: "contents" }} inert={full}>
        <Sidebar onSearch={onSearch} />
      </div>
      <div className="main">
        <header className="topbar" inert={full}>
          <button className="btn bare desk" onClick={() => setWide(!wide)} aria-label={t("sidebar")}>
            <PanelLeft className="icon" />
          </button>
          <button className="btn bare" onClick={() => history.back()} disabled={!at} aria-label={t("back")}>
            <ChevronLeft className="icon" />
          </button>
          <button className="btn bare desk" onClick={() => history.forward()} disabled={at === last} aria-label={t("forward")}>
            <ChevronRight className="icon" />
          </button>
          <nav ref={setPath} className="path" aria-label={t("path")} />
          <div className="tools">
            <div ref={setTools} style={{ display: "contents" }} />
            <button className="btn bare" onClick={() => void actions.newNote(folder)} aria-label={t("newNote")}>
              <Pencil className="icon" />
              <span className="word">{t("newNote")}</span>
            </button>
            <button className="btn bare phone" aria-haspopup="dialog" aria-label={t("settings")} onClick={openSettings}>
              <SlidersHorizontal className="icon" />
            </button>
          </div>
        </header>
        <BarPlaces value={places}>
          <Stage side={full ? null : parse(href).params.get("side")}>{children}</Stage>
        </BarPlaces>
      </div>
      <Dock onSearch={onSearch} hidden={full} />
    </div>
  )
}
