import { type SearchHit, findDelimiter, hasCloze } from "@fermate/core"
import { BookOpenText, Calendar, CircleHelp, FileText, GraduationCap, House, Inbox, Languages, type LucideIcon, Moon, Plus, Search, SlidersHorizontal } from "lucide-react"
import { type KeyboardEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from "react"
import { useActions } from "../lib/actions"
import { api } from "../lib/api"
import { base } from "../lib/base"
import { openHelp } from "../lib/dialog"
import { examDay } from "../lib/exam"
import { toPage } from "../lib/focus"
import { useI18n } from "../lib/i18n"
import { usePhone } from "../lib/media"
import { renderHit } from "../lib/render"
import { tabs } from "../lib/tabs"
import { setTheme, shown } from "../lib/theme"
import { fileHref, nameOf, notePath, usePlaceOf, useVault } from "../lib/vault"
import { Modal } from "./Dialog"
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
  run: (tab: boolean) => void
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

/** Finds notes, cards and commands. With `newTab` the plus of the tab row asks what the new tab shows. */
export function Palette({ newTab, onClose }: { newTab: boolean; onClose: () => void }) {
  const { t, lang, setLang, locale } = useI18n()
  const { files, courses } = useVault()
  const actions = useActions()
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
    const go = (href: string) => (tab: boolean) => {
      if (tab || newTab) tabs.open(base + href)
      else tabs.go(base + href)
      toPage()
    }
    const file = (group: string) => (f: (typeof files)[number]): Item => ({
      id: f.path,
      group,
      icon: f.kind === "pdf" ? BookOpenText : courses.some((c) => c.path === f.path) ? GraduationCap : FileText,
      title: f.kind === "pdf" ? nameOf(f.path) : f.title,
      hint: placeOf(f.path),
      run: go(fileHref(f)),
    })
    const pages = files.filter((f) => f.kind !== "asset")
    const commands: Item[] = [
      { id: "today", icon: House, title: t("today"), run: go("/") },
      { id: "review", icon: Cards, title: t("startReview"), run: go("/review") },
      { id: "plan", icon: Calendar, title: t("planner"), run: go("/plan") },
      { id: "courses", icon: GraduationCap, title: t("courses"), run: go("/courses") },
      { id: "daily", icon: FileText, title: t("daily"), run: (tab) => void actions.today(tab || newTab ? "tab" : "here") },
      { id: "new", icon: Plus, title: t("newNote"), run: () => void actions.newNote() },
      { id: "new-course", icon: Plus, title: t("newCourse"), words: courses.length ? [] : [t("examDate"), t("examWord")], run: () => void actions.newCourse() },
      { id: "settings", icon: SlidersHorizontal, title: t("settings"), run: go("/settings") },
      { id: "help", icon: CircleHelp, title: t("shortcuts"), run: openHelp },
      { id: "theme", icon: Moon, title: t("toggleTheme"), run: () => setTheme(shown() === "dark" ? "light" : "dark") },
      { id: "language", icon: Languages, title: t("toggleLanguage"), run: () => setLang(lang === "en" ? "de" : "en") },
    ]
    const exams: Item[] = courses.map((c) => ({ id: `exam:${c.id}`, icon: Calendar, title: t("examOf", { name: c.title }), hint: c.exam ? examDay(t, locale, c.exam) : t("enterExam"), words: [t("examDate"), t("examWord")], run: go(`/courses?course=${encodeURIComponent(c.id)}`) }))
    if (!typed) {
      const recent = tabs.state.recent.flatMap((p) => pages.find((f) => f.path === p) ?? []).slice(0, 5)
      return [...recent.map(file(t("recent"))), ...commands.map((c) => ({ ...c, group: t("commands") }))]
    }

    const rank = <T,>(all: T[], words: (x: T) => string[]) =>
      all.map((x) => ({ x, s: Math.max(...words(x).map((w) => score(typed, w))) })).sort((a, b) => b.s - a.s)
    const names = rank(pages, (f) => [f.title, f.path])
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
      run: go(`${notePath(h.path)}?line=${h.line}`),
    })
    const found = [
      ...best(names, 7).map(file(t("notes"))),
      ...best(verbs, 5).map((c) => ({ ...c, group: t("commands") })),
      ...hits.filter(isCard).slice(0, 6).map(line(t("cards"), Cards)),
      ...hits.filter((h) => !isCard(h)).slice(0, 6).map(line(t("inText"), FileText)),
    ]
    // Enter before the hits are there, or without any, searches and makes no note.
    const own: Item[] = [
      { id: "all", icon: Search, title: t("searchAll", { name: typed }), run: go(`/search?q=${encodeURIComponent(typed)}`) },
      { id: "create", icon: Plus, title: t("createNamed", { name: typed }), run: (tab) => void actions.createNote(typed, "", tab || newTab ? "tab" : "here") },
      { id: "capture", icon: Inbox, title: `${t("capture")}: ${typed}`, run: () => void actions.capture(typed) },
    ]
    return [...found, ...own]
    // The actions are new with each change of the vault, which `files` stands for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, courses, hits, typed, t, lang, newTab, setLang, locale, phone])

  const nothing = asked === typed && typed.length > 1 && items.every((x) => !x.group)
  useEffect(() => setSel(0), [typed])
  useEffect(() => {
    list.current?.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: "nearest" })
  }, [sel])

  const run = (item: Item | undefined, e: KeyboardEvent | MouseEvent) => {
    if (!item) return
    onClose()
    item.run(e.metaKey || e.ctrlKey)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === "ArrowDown") setSel((s) => Math.min(items.length - 1, s + 1))
    else if (e.key === "ArrowUp") setSel((s) => Math.max(0, s - 1))
    else if (e.key === "Enter") run(items[sel], e)
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") onClose()
    else return
    e.preventDefault()
  }

  return (
    <Modal className="find" label={t("search")} onClose={onClose} onKeyDown={onKeyDown}>
      <div className="find-in">
        <Search className="icon" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("searchPlaceholder")} aria-label={t("search")} role="combobox" aria-expanded aria-controls="found" aria-activedescendant={`found-${sel}`} autoComplete="off" spellCheck={false} />
      </div>
      <p role="status" className={nothing ? "m none" : "sr"}>
        {nothing && t("noResults")}
      </p>
      <ul ref={list} id="found" role="listbox" aria-label={t("results")}>
        {items.map((item, i) => (
          <li key={item.id} role="presentation" className={item.group ? "" : "own"}>
            {item.group !== items[i - 1]?.group && item.group && <div className="lab">{item.group}</div>}
            <button id={`found-${i}`} role="option" aria-selected={i === sel} tabIndex={-1} data-i={i} className="hit" onMouseMove={() => setSel(i)} onClick={(e) => run(item, e)}>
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
