import { type Backlink, type DueCard, apiUrl, decodeTarget, headingAt, parseBlocks, parseNote } from "@fermate/core"
import { snippet } from "@codemirror/autocomplete"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { BookOpenText, Calendar, Ellipsis, FolderInput, LayoutTemplate, Link as LinkIcon, List, Pin, PinOff, SlidersHorizontal, Sparkles, Trash2 } from "lucide-react"
import { type MouseEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { useLocation, useSearchParams } from "wouter"
import { Bar } from "../components/Bar"
import { Empty } from "../components/Empty"
import { Note as Later } from "../components/Later"
import { Generate, useSuggestions } from "../components/Generate"
import { NoteCards } from "../components/NoteCards"
import { usePanel } from "../components/Panel"
import { Properties } from "../components/Properties"
import { Refs } from "../components/Refs"
import { Title } from "../components/Title"
import { Cards } from "../components/icons"
import { insertTemplate, loadTemplates } from "../editor/commands"
import { firstWords, showHead, withLine } from "../editor/head"
import { detectIndent } from "../editor/outliner"
import { type Place, badgeFor, setBadges } from "../editor/preview"
import { runTo } from "../editor/run"
import { editorExtensions } from "../editor/setup"
import { fromOutside, placeIn, setText } from "../editor/sync"
import { takeFresh, useActions } from "../lib/actions"
import { ApiError, type Mention, api, known } from "../lib/api"
import { base } from "../lib/base"
import { openMenu, say, sure, tell } from "../lib/dialog"
import { type Draft, statusOf } from "../lib/drafts"
import { mayBring, useVaultEvents } from "../lib/events"
import { useI18n } from "../lib/i18n"
import { usePhone } from "../lib/media"
import { nav } from "../lib/nav"
import { reason } from "../lib/reason"
import { goToPage, noteOpened } from "../lib/spot"
import { drafts, useDrafts } from "../lib/unsaved"
import { byPath, coursePath, folderOf, nameOf, notePath, pdfPath, titleOf, useVault } from "../lib/vault"

interface Heading {
  level: number
  text: string
  line: number
}

const outlineOf = (doc: string): Heading[] => {
  const out: Heading[] = []
  let fence = false
  doc.split("\n").forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence
    const m = !fence && /^(#{1,6})\s+(.*?)(\s\^[\w-]+)?\s*$/.exec(l)
    if (m) out.push({ level: m[1].length, text: m[2], line: i })
  })
  // The title stands on the page already.
  const rest = out[0]?.level === 1 ? out.slice(1) : out
  const top = Math.min(...rest.map((h) => h.level))
  return rest.map((h) => ({ ...h, level: h.level - top }))
}

/** On a phone the focus would open the keyboard over half of the note. */
const hasMouse = () => matchMedia("(pointer: fine)").matches

function Note({ path, pane = "main" }: { path: string; pane?: "main" | "side" }) {
  const { t, locale } = useI18n()
  const { files, aliases, courses, pins, togglePin, side: beside, setSide } = useVault()
  const actions = useActions()
  const [, navigate] = useLocation()
  const [params] = useSearchParams()
  const page = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const owner = useRef<Draft | null>(null)
  const filesRef = useRef(files)
  const aliasesRef = useRef(aliases)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [failed, setFailed] = useState<"missing" | "offline" | null>(null)
  /** Goes up when the file may have come. */
  const came = useRef(0)
  const changes = useDrafts()
  const missing = failed ?? (draft?.missing ? "missing" : null)
  const [backlinks, setBacklinks] = useState(() => known<Backlink[]>(apiUrl("/api/backlinks", { path })) ?? [])
  const [mentions, setMentions] = useState(() => known<Mention[]>(apiUrl("/api/unlinked", { path })) ?? [])
  const [cards, setCards] = useState(() => known<DueCard[]>(apiUrl("/api/cards", { path })))
  /** How many of them a review would show now. */
  const [waiting, setWaiting] = useState(() => known<DueCard[]>(apiUrl("/api/due", { path }))?.length ?? 0)
  const [panel, showsPanel, togglePanel] = usePanel()
  const [templates, setTemplates] = useState<{ path: string; title: string }[]>([])
  const [suggesting, setSuggesting] = useState(false)
  const [describing, setDescribing] = useState(false)
  const suggestions = useSuggestions()
  const side = pane === "side"
  const phone = usePhone()

  useEffect(() => {
    filesRef.current = files
    aliasesRef.current = aliases
  }, [files, aliases])

  const loadCards = useCallback(() => {
    api.cards(path).then(setCards, () => {})
    if (!side) api.due(undefined, path).then((q) => setWaiting(q.length), () => {})
  }, [path, side])
  const loadMeta = useCallback(() => {
    loadCards()
    if (side) return
    api.backlinks(path).then(setBacklinks, () => setBacklinks([]))
    api.unlinked(path).then(setMentions, () => setMentions([]))
  }, [path, side, loadCards])

  useEffect(() => {
    if (!draft || draft.path === path) return
    // The note was moved, here or by another program.
    if (side) setSide(draft.path)
    else navigate(notePath(draft.path), { replace: true })
  }, [draft, changes, path, side, setSide, navigate])

  // The view of a note that is moved goes and comes again. In a layout effect it still has the focus.
  useLayoutEffect(() => () => void (view.current?.hasFocus && drafts.keepCursor(owner.current!, view.current.state.selection.main)), [])

  const version = draft?.base.hash
  useEffect(() => {
    if (!draft) return
    loadMeta()
  }, [draft, version, loadMeta])

  useEffect(() => void loadTemplates().then(setTemplates), [])

  const toText = useCallback(() => {
    const v = view.current
    if (!v) return
    v.dispatch({ selection: { anchor: firstWords(v.state.doc) }, scrollIntoView: true })
    v.focus()
  }, [])
  const toTitle = useCallback(() => {
    const el = page.current?.querySelector<HTMLElement>(".title [contenteditable]")
    el?.focus()
    if (el) window.getSelection()?.selectAllChildren(el)
    window.getSelection()?.collapseToEnd()
  }, [])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const close = noteOpened(path, (block) => {
      // The text of the note comes with an event of its own, before or after this.
      const look = (tries: number) => {
        const v = view.current
        const line = v?.state.doc.toString().split("\n").findIndex((l) => l.trimEnd().endsWith(` ^${block}`)) ?? -1
        if (v && line >= 0) v.dispatch({ effects: EditorView.scrollIntoView(v.state.doc.line(line + 1).from, { y: "center" }) })
        else if (tries) timer = setTimeout(() => look(tries - 1), 100)
      }
      look(30)
    })
    return () => (close(), clearTimeout(timer))
  }, [path])

  const show = useCallback((text: string, undoable: boolean) => view.current && setText(view.current, withLine(text), undoable), [])

  const actionsRef = useRef(actions)
  useEffect(() => {
    actionsRef.current = actions
  })
  const openLink = useCallback(
    async (target: string, place: Place, isMarkdown = false) => {
      const show = (href: string) => (place === "tab" ? void window.open(base + href, "_blank") : navigate(href))
      if (target.startsWith("#")) return show(`/tag/${encodeURIComponent(target.slice(1))}`)
      if (/^[a-z]+:/i.test(target)) return void window.open(target, "_blank", "noopener")
      const link = decodeTarget(target)
      const found = await api.resolve(link, path, isMarkdown)
      const [name, first = ""] = link.split("#")
      const anchor = found.path ? found.anchor.slice(1) : first
      const p = found.path
      if (!p) {
        const yes = await sure({ title: t("notYet", { name: nameOf(name) }), action: t("createNote") })
        return yes ? actionsRef.current.createNote(name, folderOf(path), place) : undefined
      }
      if (/\.pdf$/i.test(p)) {
        const page = Number(/^page=(\d+)/.exec(anchor)?.[1])
        const isBeside = p === nav.beside
        if (page && (isBeside || place === "side")) goToPage(p, page)
        if (isBeside && place !== "tab") return
        return place === "side" ? setSide(p) : show(`${pdfPath(p)}${page ? `?page=${page}` : ""}`)
      }
      if (place === "side") return setSide(p)
      show(`${notePath(p)}${anchor ? `?anchor=${encodeURIComponent(anchor)}` : ""}`)
    },
    [path, navigate, setSide, t],
  )
  const openRef = useRef(openLink)
  useEffect(() => {
    openRef.current = openLink
  }, [openLink])

  useEffect(() => {
    let close: (() => void) | undefined
    let cancelled = false
    const open = (d: Draft) => {
      if (cancelled || !host.current) return
      const content = withLine(d.text)
      const doc = EditorState.create({ doc: content }).doc
      const v = new EditorView({
        parent: host.current,
        state: EditorState.create({
          doc,
          selection: { anchor: firstWords(doc) },
          extensions: [
            editorExtensions({
              indent: detectIndent(content),
              placeholder: t("emptyNote"),
              env: {
                path,
                t: t as (k: string) => string,
                insertLater: (last, at, words) =>
                  void drafts.load(d.path).then((now) => {
                    const place = placeIn(last, at, now.text)
                    drafts.change(now, now.text.slice(0, place) + words + now.text.slice(place))
                  }, tell),
              },
              onUp: toTitle,
              onLink: (...link) => void openRef.current(...link).catch(tell),
              names: () => {
                const linked = filesRef.current.filter((f) => f.kind !== "asset").map((f) => ({ label: nameOf(f.path), path: f.path }))
                const seen = new Set<string>()
                const shared = new Set(linked.map((f) => f.label.toLowerCase()).filter((name) => seen.has(name) || !seen.add(name)))
                return [
                  ...linked.map(({ label, path }) => ({ label, detail: folderOf(path), target: shared.has(label.toLowerCase()) ? path.replace(/\.md$/i, "") : label })),
                  ...Object.entries(aliasesRef.current).map(([a, p]) => ({ label: a, detail: `→ ${p.replace(/\.md$/i, "")}`, target: a })),
                ]
              },
            }),
            EditorView.updateListener.of((u) => {
              if (u.docChanged && !u.transactions.some((tr) => tr.annotation(fromOutside))) drafts.change(owner.current!, u.state.doc.toString(), show)
            }),
          ],
        }),
      })
      view.current = v
      owner.current = d
      drafts.attach(d, show)
      setDraft(d)
      close = () => {
        drafts.release(d, show)
        v.destroy()
        view.current = null
      }
      if (d.cursor) {
        v.dispatch({ selection: d.cursor, scrollIntoView: true })
        v.focus()
        d.cursor = undefined
      } else if (takeFresh(path)) {
        v.dispatch({ selection: { anchor: v.state.doc.length }, scrollIntoView: true })
        v.focus()
      }
    }
    const load = () => {
      const before = came.current
      drafts.load(path).then(open, (e) => {
        if (cancelled) return
        if (came.current > before) load()
        // At once, so that the next event finds it.
        else flushSync(() => setFailed(e instanceof ApiError && e.status === 404 ? "missing" : "offline"))
      })
    }
    const d = drafts.get(path)
    if (d) open(d)
    else if (!missing) load()
    return () => {
      cancelled = true
      close?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, missing])

  // Not again when somebody comes back to where they had scrolled.
  const spot = `${params.get("line") ?? ""}#${params.get("anchor") ?? ""}`
  useEffect(() => {
    if (!draft || side || nav.places.has(nav.state.at)) return
    const [row, anchor] = [params.get("line"), params.get("anchor")]
    const lines = draft.text.split("\n")
    const blocks = parseBlocks(draft.text)
    const line = row
      ? Number(row)
      : anchor?.startsWith("^")
        ? lines.findIndex((l) => l.trimEnd().endsWith(` ${anchor}`))
        : anchor
          ? (blocks[headingAt(blocks, anchor)]?.line ?? -1)
          : -1
    if (line < 0 || !view.current) return
    runTo(view.current, line)
    if (hasMouse()) view.current.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, side, spot])

  const stateOf = useCallback((c: DueCard) => badgeFor(c.state, c.due, locale, { new: t("new").toLowerCase(), due: t("due").toLowerCase() }), [locale, t])
  useEffect(() => {
    const v = view.current
    if (!v) return
    const byLine = new Map<number, DueCard[]>()
    for (const c of cards ?? []) byLine.set(c.line, [...(byLine.get(c.line) ?? []), c])
    const badges = [...byLine].map(([line, cs]) => {
      const soonest = cs.reduce((a, b) => (a.state === 0 ? b : b.state === 0 ? a : (a.due ?? "") < (b.due ?? "") ? a : b))
      return { line, text: stateOf(soonest) }
    })
    v.dispatch({ effects: setBadges.of(badges) })
  }, [cards, stateOf, draft])

  useVaultEvents((e) => {
    if (mayBring(e, path)) {
      came.current++
      if (missing) {
        setDraft(null)
        setFailed(null)
      }
    }
    if (e.type === "reviews") return loadCards()
    if (e.type === "reconnect") loadMeta()
    else if (e.path !== path && !side) api.backlinks(path).then(setBacklinks, () => {})
  })

  useEffect(() => {
    if (side) return
    const flush = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault()
        void drafts.saveAll()
      }
    }
    window.addEventListener("keydown", flush)
    return () => window.removeEventListener("keydown", flush)
  }, [side])

  const name = nameOf(path)
  if (missing) {
    const [title, text, action, run] = missing === "missing" ? ([t("noteMissing"), path, t(side ? "close" : "toToday"), () => (side ? setSide(null) : navigate("/"))] as const) : ([t("offlineTitle"), t("noAnswer"), t("retry"), () => setFailed(null)] as const)
    return (
      <Empty title={title} text={text}>
        <Bar title={name} path={[{ href: "/notes", name: t("notes") }]} />
        <button className="btn" onClick={run}>
          {action}
        </button>
      </Empty>
    )
  }

  const isSaving = draft && !draft.theirs && !draft.failed && statusOf(draft) !== "saved"
  const course = courses.find((c) => c.path === path || (c.id && path.startsWith(`${c.id}/`)))
  const own = course?.path === path ? course : undefined
  const pdfs = files
    .filter((f) => f.kind === "pdf" && (folderOf(f.path) === folderOf(path) || draft?.text.includes(nameOf(f.path))))
    .sort((a, b) => Number(name.startsWith(nameOf(b.path).replace(/\.pdf$/i, ""))) - Number(name.startsWith(nameOf(a.path).replace(/\.pdf$/i, ""))) || byPath(a, b))
  const pinned = pins.includes(path)

  const toEnd = (e: MouseEvent) => {
    const v = view.current
    if (!v || !(e.target as HTMLElement).matches(".note, .note-in, .note-in > .in, .refs, .in > :not(.warn, .title)")) return
    e.preventDefault()
    v.dispatch({ selection: { anchor: v.state.doc.length }, scrollIntoView: true })
    v.focus()
  }

  /** A card to type over, below everything else. It shows how a card is written. */
  const writeCard = () => {
    const v = view.current
    if (!v) return
    const { doc } = v.state
    // An empty bullet at the end is taken for it. The snippet takes over the indentation of the line it starts in.
    const from = /(?<=^|\n)[ \t]*[-*+]\s*$/.exec(doc.toString())?.index ?? doc.length
    v.dispatch({ changes: { from, to: doc.length, insert: from && doc.sliceString(from - 1, from) !== "\n" ? "\n" : "" } })
    const end = v.state.doc.length
    snippet(`- #{${t("question")}} >> #{${t("answer")}}`)(v, null, end, end)
    v.focus()
  }

  const menu = (e: MouseEvent) => {
    const outline = outlineOf(draft?.text ?? "")
    const v = view.current
    openMenu(e, [
      !!own && { label: t("courseSettings"), icon: Calendar, run: () => navigate(coursePath(own.id, true)) },
      outline.length > 1 && !!v && { label: t("outline"), icon: List, run: () => openMenu(e, outline.map((h) => ({ label: `${"\u2003".repeat(h.level)}${h.text}`, run: () => runTo(v, h.line, true) }))) },
      pdfs.length > 0 && !beside && { label: t(phone ? "openPdf" : "pdfBeside"), icon: BookOpenText, run: () => (pdfs.length === 1 ? setSide(pdfs[0].path) : openMenu(e, pdfs.map((f) => ({ label: nameOf(f.path).replace(/\.pdf$/i, ""), icon: BookOpenText, run: () => setSide(f.path) })))) },
      templates.length > 0 && !!v && {
        label: t("insertTemplate"),
        icon: LayoutTemplate,
        run: () =>
          openMenu(e, templates.map((x) => ({ label: x.title, run: () => (v.focus(), void insertTemplate(v, x.path, path, v.state.selection.main.from, v.state.selection.main.to).catch(tell)) }))),
      },
      suggestions && { label: t("suggest"), icon: Sparkles, run: () => setSuggesting(true) },
      !!draft && !draft.theirs && { label: t("properties"), icon: SlidersHorizontal, run: () => setDescribing(true) },
      "line",
      { label: t(pinned ? "unpin" : "pin"), icon: pinned ? PinOff : Pin, run: () => togglePin(path) },
      { label: t("move"), icon: FolderInput, run: () => void actions.move(path) },
      // Browsers have a clipboard only on a page that nobody can listen to.
      !!navigator.clipboard && { label: t("copyLink"), icon: LinkIcon, run: () => void navigator.clipboard.writeText(location.origin + base + notePath(path)).then(() => say(t("linkCopied")), tell) },
      "line",
      { label: t("delete"), icon: Trash2, danger: true, run: () => void actions.remove(path) },
    ])
  }

  const title = draft && !draft.theirs ? parseNote(path, draft.text).title : titleOf(files, path)
  const gone = draft?.theirs?.hash === null
  const text = (
    <div className="in">
      <Bar title={title} path={[course ? { href: coursePath(course.id), name: course.title } : { href: "/notes", name: t("notes") }]}>
        {isSaving && <span className="m fine late">{t("saving")}</span>}
        {!side && (
          <>
            {cards && (
              <button className="btn bare" onClick={togglePanel} aria-pressed={showsPanel} aria-label={t("nCards", { n: cards.length })}>
                <Cards className="icon" />
                {phone ? cards.length : t("nCards", { n: cards.length })}
              </button>
            )}
            <button className="btn bare" onClick={menu} aria-label={t("more")} aria-haspopup="menu">
              <Ellipsis className="icon" />
            </button>
          </>
        )}
      </Bar>
      {draft?.theirs ? (
        <div className="warn top" role="alert">
          <span>{t(gone ? "deletedMeanwhile" : "conflict")}</span>
          <div className="acts">
            <button className="btn alt" onClick={() => drafts.keepMine(draft)}>
              {t("keepMine")}
            </button>
            <button className="btn alt" onClick={() => drafts.takeTheirs(draft)}>
              {t(gone ? "discardMine" : "takeTheirs")}
            </button>
          </div>
        </div>
      ) : (
        draft?.failed && (
          <div className="warn top" role="alert">
            <span>
              {t(draft.notKept ? "notKept" : "notSaved")} {draft.failed instanceof ApiError && reason(draft.failed, t)}
            </span>
          </div>
        )
      )}
      <Title title={title} draft={draft} onDown={toText} />
      <div ref={host} />
    </div>
  )

  if (side)
    return (
      <div ref={page} className="note alone" onMouseDown={toEnd}>
        {text}
      </div>
    )
  return (
    <div ref={page} className="note" onMouseDown={toEnd}>
      <div className="note-in">
        {text}
        <Refs backlinks={backlinks} mentions={mentions} onBeside={setSide} onLink={(m) => void api.linkMention(m.path, m.line, path).then(loadMeta).catch(tell)} />
      </div>
      {cards && <NoteCards ref={panel} open={showsPanel} path={path} cards={cards} waiting={waiting} stateOf={stateOf} onJump={(line) => view.current && runTo(view.current, line, true)} onWrite={writeCard} />}
      {describing && draft && <Properties text={draft.text} course={!!own} onSave={(now) => now !== draft.text && drafts.change(draft, now)} onText={() => view.current && showHead(view.current)} onClose={() => setDescribing(false)} />}
      {suggesting && <Generate path={path} onClose={() => setSuggesting(false)} />}
    </div>
  )
}

Later.is(Note)
