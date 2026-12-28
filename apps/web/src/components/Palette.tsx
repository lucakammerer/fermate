import { type SearchHit, findDelimiter, hasCloze } from "@fermate/core"
import { BookOpenText, Calendar, CircleHelp, FileText, GraduationCap, Hash, House, Inbox, Languages, type LucideIcon, Moon, Pencil, Plus, Search, SlidersHorizontal } from "lucide-react"
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { useLocation } from "wouter"
import { useActions } from "../lib/actions"
import { api } from "../lib/api"
import { base } from "../lib/base"
import { openHelp, openSettings } from "../lib/dialog"
import { examDay } from "../lib/exam"
import { useI18n } from "../lib/i18n"
import { usePhone } from "../lib/media"
import { useNav } from "../lib/nav"
import { renderHit } from "../lib/render"
import { setTheme, shown } from "../lib/theme"
import { coursePath, fileHref, nameOf, notePath, usePlaceOf, useVault } from "../lib/vault"
import { Modal } from "./Dialog"
import { Thumb } from "./Thumb"
import { Cards } from "./icons"

interface Item {
  id: string
  group?: string
  icon: LucideIcon
  title: string
  html?: string
  hint?: string
  /** Other words that people look for. */
  words?: string[]
  href?: string
  run?: () => void
}

function score(q: string, s: string): number {
  const a = q.toLowerCase()
  const b = s.toLowerCase()
  if (b.includes(a)) return 100 - b.indexOf(a)
  let i = 0
  for (const ch of b) if (ch === a[i]) i++
  return i === a.length ? 10 : -1
}

const isCard = (h: SearchHit) => {
  const line = h.snippet.replace(/\[\[\[|\]\]\]/g, "")
  return !!findDelimiter(line) || hasCloze(line)
}

/** Finds notes, cards and commands. */
export function Palette({ onClose }: { onClose: () => void }) {
  const { t, lang, setLang, locale } = useI18n()
  const { files, courses, tags } = useVault()
  const actions = useActions()
  const [, navigate] = useLocation()
  const { recent: opened } = useNav()
  const placeOf = usePlaceOf()
  const phone = usePhone()
  const [q, setQ] = useState("")
  const [hits, setHits] = useState<SearchHit[]>([])
  const [asked, setAsked] = useState("")
  const [sel, setSel] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const typed = q.trim()

  useEffect(() => {
    if (typed.length < 2) return setHits([])
    let live = true
    const id = setTimeout(() => api.search(typed, 24).then((h) => live && (setHits(h), setAsked(typed)), () => live && setHits([])), 90)
    return () => {
      live = false
      clearTimeout(id)
    }
  }, [typed])

  const items = useMemo(() => {
    const file = (group?: string) => (f: (typeof files)[number]): Item => ({
      id: f.path,
      group,
      icon: f.kind === "pdf" ? BookOpenText : courses.some((c) => c.path === f.path) ? GraduationCap : FileText,
      title: f.kind === "pdf" ? nameOf(f.path) : f.title,
      hint: placeOf(f.path),
      href: fileHref(f),
    })
    const pages = files.filter((f) => f.kind !== "asset" && !courses.some((c) => c.path === f.path))
    const first: Item[] = [
      { id: "new", icon: Pencil, title: t("newNote"), run: () => void actions.newNote() },
      { id: "review", icon: Cards, title: t("review"), href: "/review" },
    ]
    if (!typed) return [...first, ...opened.flatMap((p) => pages.find((f) => f.path === p) ?? []).slice(0, 5).map(file(t("recentShort")))]

    const commands: Item[] = [
      ...first,
      { id: "today", icon: House, title: t("today"), href: "/" },
      { id: "plan", icon: Calendar, title: t("planner"), href: "/plan" },
      { id: "courses", icon: GraduationCap, title: t("courses"), href: "/courses" },
      { id: "notes", icon: FileText, title: t("notes"), href: "/notes" },
      { id: "daily", icon: FileText, title: t("daily"), run: () => void actions.today() },
      { id: "new-course", icon: Plus, title: t("newCourse"), words: courses.length ? [] : [t("examDate"), t("examWord")], run: () => void actions.newCourse() },
      { id: "settings", icon: SlidersHorizontal, title: t("settings"), run: openSettings },
      { id: "help", icon: CircleHelp, title: t("shortcuts"), run: openHelp },
      { id: "theme", icon: Moon, title: t("toggleTheme"), run: () => setTheme(shown() === "dark" ? "light" : "dark") },
      { id: "language", icon: Languages, title: t("toggleLanguage"), run: () => setLang(lang === "en" ? "de" : "en") },
      ...tags.map(({ tag }) => ({ id: `#${tag}`, icon: Hash, title: `#${tag}`, href: `/tag/${encodeURIComponent(tag)}` })),
    ]
    const exams: Item[] = courses.map((c) => ({ id: `exam:${c.id}`, icon: Calendar, title: t("examOf", { name: c.title }), hint: c.exam ? examDay(t, locale, c.exam) : t("enterExam"), words: [t("examDate"), t("examWord")], href: coursePath(c.id, true) }))

    const rank = <T,>(all: T[], words: (x: T) => string[]) =>
      all.map((x) => ({ x, s: Math.max(...words(x).map((w) => score(typed, w))) })).sort((a, b) => b.s - a.s)
    const places: Item[] = [...courses.map((c) => ({ id: `${c.id}/`, icon: GraduationCap, title: c.title, hint: t("course"), words: [c.id], href: coursePath(c.id) })), ...pages.map((f) => ({ ...file()(f), words: [f.path] }))]
    const names = rank(places, (x) => [x.title, ...(x.words ?? [])])
    const verbs = rank([...exams, ...commands], (c) => [c.title, ...(c.words ?? [])])
    // Letters that are only somewhere in the name count as long as nothing has the whole word.
    const least = Math.max(names[0]?.s ?? 0, verbs[0].s) > 10 ? 11 : 0
    const best = <T,>(all: { x: T; s: number }[], n: number) => all.filter(({ s }) => s >= least).slice(0, n).map(({ x }) => x)
    const line = (group: string, icon: LucideIcon) => (h: SearchHit): Item => ({
      id: `${h.path}:${h.line}`,
      group,
      icon,
      title: h.title,
      html: renderHit(h.snippet.replace(/^\s*[-*+]\s+/, ""), phone ? 14 : 44),
      hint: h.title || nameOf(h.path),
      href: `${notePath(h.path)}?line=${h.line}`,
    })
    const found = [
      ...best(names, 7).map((x) => ({ ...x, group: t("notes") })),
      ...best(verbs, 5).map((c) => ({ ...c, group: t("commands") })),
      ...hits.filter(isCard).slice(0, 6).map(line(t("cards"), Cards)),
      ...hits.filter((h) => !isCard(h)).slice(0, 6).map(line(t("inText"), FileText)),
    ]
    // Enter before the hits are there, or without any, searches and makes no note.
    const own: Item[] = [
      { id: "all", icon: Search, title: t("searchAll", { name: typed }), href: `/search?q=${encodeURIComponent(typed)}` },
      { id: "create", icon: Plus, title: t("createNamed", { name: typed }), run: () => void actions.createNote(typed) },
      { id: "capture", icon: Inbox, title: `${t("capture")}: ${typed}`, run: () => void actions.capture(typed) },
    ]
    return [...found, ...own]
    // The actions are new with each change of the vault, which `files` stands for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, courses, tags, hits, typed, t, lang, setLang, locale, phone])

  const nothing = asked === typed && typed.length > 1 && items.every((x) => !x.group)
  useEffect(() => setSel(0), [typed])
  useEffect(() => {
    list.current?.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: "nearest" })
  }, [sel])

  const run = (item: Item | undefined, tab: boolean) => {
    if (!item) return
    if (tab && item.href) return void window.open(base + item.href, "_blank")
    // The focus goes back to the page first, and the item may move it on.
    flushSync(onClose)
    if (item.href) navigate(item.href)
    else item.run!()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === "ArrowDown") setSel((s) => Math.min(items.length - 1, s + 1))
    else if (e.key === "ArrowUp") setSel((s) => Math.max(0, s - 1))
    else if (e.key === "Enter") run(items[sel], e.metaKey || e.ctrlKey)
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") onClose()
    else return
    e.preventDefault()
  }

  return (
    <Modal className="palette" label={t("search")} onClose={onClose} onKeyDown={onKeyDown}>
      <label>
        <Search className="icon m" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("searchPlaceholder")} aria-label={t("search")} role="combobox" aria-expanded aria-controls="found" aria-activedescendant={`found-${sel}`} autoComplete="off" spellCheck={false} />
        <kbd>esc</kbd>
      </label>
      <p role="status" className={nothing ? "m none" : "sr"}>
        {nothing && t("noResults")}
      </p>
      <ul ref={list} id="found" role="listbox" aria-label={t("results")}>
        {items.map((item, i) => (
          <li key={item.id} role="presentation" className={item.group ? "" : "own"}>
            {item.group !== items[i - 1]?.group && item.group && <div className="lab">{item.group}</div>}
            <button id={`found-${i}`} role="option" aria-selected={i === sel} tabIndex={-1} data-i={i} className="hit" onPointerMove={() => i !== sel && setSel(i)} onClick={(e) => run(item, e.metaKey || e.ctrlKey)}>
              {i === sel && <Thumb group="palette" />}
              <item.icon className="icon" />
              {item.html ? <span className="cut" dangerouslySetInnerHTML={{ __html: item.html }} /> : <span className="cut">{item.title}</span>}
              {item.hint && <small className="cut">{item.hint}</small>}
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  )
}
