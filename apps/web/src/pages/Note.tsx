import { type Backlink, type DueCard, decodeTarget } from "@fermate/core"
import { snippet } from "@codemirror/autocomplete"
import { EditorSelection, EditorState, Text } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { BookOpenText, Calendar, Ellipsis, FolderInput, List, Pencil, Pin, PinOff, SlidersHorizontal, Sparkles, Trash2 } from "lucide-react"
import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react"
import { Link, useLocation, useSearchParams } from "wouter"
import { Bar } from "../components/Bar"
import { Empty } from "../components/Empty"
import { Note as Later } from "../components/Later"
import { Generate, useSuggestions } from "../components/Generate"
import { type Heading, NoteCards } from "../components/NoteCards"
import { Properties } from "../components/Properties"
import { Refs } from "../components/Refs"
import { textStart } from "../editor/blocks"
import { detectIndent } from "../editor/outliner"
import { type Place, badgeFor, setBadges } from "../editor/preview"
import { editorExtensions } from "../editor/setup"
import { fromOutside, setText } from "../editor/sync"
import { takeFresh, useActions } from "../lib/actions"
import { ApiError, type Mention, api } from "../lib/api"
import { base } from "../lib/base"
import { openMenu, sure, tell } from "../lib/dialog"
import { type Draft, statusOf } from "../lib/drafts"
import { useVaultEvents } from "../lib/events"
import { examDay } from "../lib/exam"
import { useI18n } from "../lib/i18n"
import { usePhone } from "../lib/media"
import { nav } from "../lib/nav"
import { goToPage, noteOpened } from "../lib/spot"
import { drafts, useDrafts } from "../lib/unsaved"
import { byPath, folderOf, nameOf, notePath, pdfPath, titleOf, useVault } from "../lib/vault"

const outlineOf = (doc: string): Heading[] => {
  const out: Heading[] = []
  let fence = false
  doc.split(/\r?\n/).forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence
    const m = !fence && /^(#{1,6})\s+(.*?)(\s\^[\w-]+)?\s*$/.exec(l)
    if (m) out.push({ level: m[1].length, text: m[2], line: i })
  })
  // The title stands on the page already.
  if (out[0]?.level === 1 && !out.slice(1).some((h) => h.level === 1)) return out.slice(1).map((h) => ({ ...h, level: h.level - 1 }))
  return out
}

/** On a phone the focus would open the keyboard over half of the note. */
const hasMouse = () => matchMedia("(pointer: fine)").matches

function Note({ path, pane = "main" }: { path: string; pane?: "main" | "side" }) {
  const { t, locale } = useI18n()
  const { files, aliases, courses, pins, togglePin, side: beside, setSide } = useVault()
  const actions = useActions()
  const [, navigate] = useLocation()
  const [params] = useSearchParams()
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const owner = useRef<Draft | null>(null)
  const filesRef = useRef(files)
  const aliasesRef = useRef(aliases)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [failed, setFailed] = useState<"missing" | "offline" | null>(null)
  const changes = useDrafts()
  const missing = failed ?? (draft?.missing ? "missing" : null)
  const [backlinks, setBacklinks] = useState<Backlink[]>([])
  const [mentions, setMentions] = useState<Mention[]>([])
  const [cards, setCards] = useState<DueCard[]>()
  /** How many of them a review would show now. */
  const [waiting, setWaiting] = useState(0)
  const [outline, setOutline] = useState<Heading[]>([])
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
    if (view.current?.hasFocus) drafts.keepCursor(draft, view.current.state.selection.main)
    if (side) setSide(draft.path)
    else navigate(notePath(draft.path), { replace: true })
  }, [draft, changes, path, side, setSide, navigate])

  const version = draft?.base.hash
  useEffect(() => {
    if (!draft) return
    setOutline(outlineOf(draft.text))
    loadMeta()
  }, [draft, version, loadMeta])

  const jump = (line: number, focus = hasMouse()) => {
    const v = view.current
    if (!v) return
    const l = v.state.doc.line(Math.min(v.state.doc.lines, line + 1))
    v.dispatch({ selection: EditorSelection.cursor(l.to), effects: EditorView.scrollIntoView(l.from, { y: "center" }) })
    if (focus) v.focus()
  }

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

  const show = useCallback((text: string, undoable: boolean) => view.current && setText(view.current, text, undoable), [])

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
      const anchor = found.path ? (found.anchor.split("#")[1] ?? "") : first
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
      const content = d.text
      const v = new EditorView({
        parent: host.current,
        state: EditorState.create({
          doc: content,
          selection: { anchor: textStart(Text.of(content.split("\n"))) },
          extensions: [
            editorExtensions({
              indent: detectIndent(content),
              placeholder: t("emptyNote"),
              env: { path, t: t as (k: string) => string },
              onLink: (...link) => void openRef.current(...link).catch(tell),
              names: () => [
                ...filesRef.current
                  .filter((f) => f.kind !== "asset")
                  .map((f) => ({ label: f.kind === "note" ? f.path.split("/").pop()!.replace(/\.md$/i, "") : f.path.split("/").pop()!, detail: f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "" })),
                ...Object.entries(aliasesRef.current).map(([a, p]) => ({ label: a, detail: `→ ${p.replace(/\.md$/i, "")}` })),
              ],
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
    const d = drafts.get(path)
    if (d) open(d)
    // There is nothing to load where the draft has just found the file gone.
    else if (!draft?.missing) drafts.load(path).then(open, (e) => setFailed(e instanceof ApiError && e.status === 404 ? "missing" : "offline"))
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
    const line = row
      ? Number(row)
      : anchor?.startsWith("^")
        ? lines.findIndex((l) => l.trimEnd().endsWith(` ${anchor}`))
        : anchor
          ? lines.findIndex((l) => new RegExp(`^#{1,6}\\s+${anchor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i").test(l))
          : -1
    if (line >= 0) jump(line)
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
    if (e.type === "reviews") return loadCards()
    if (e.type === "reconnect") {
      loadMeta()
      if (failed === "offline") setFailed(null)
    }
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
  const pdfs = files
    .filter((f) => f.kind === "pdf" && (folderOf(f.path) === folderOf(path) || draft?.text.includes(nameOf(f.path))))
    .sort((a, b) => Number(name.startsWith(nameOf(b.path).replace(/\.pdf$/i, ""))) - Number(name.startsWith(nameOf(a.path).replace(/\.pdf$/i, ""))) || byPath(a, b))
  const pinned = pins.includes(path)

  const toEnd = (e: MouseEvent) => {
    const v = view.current
    if (!v || !(e.target as HTMLElement).matches(".note, .note > .in, .refs, .in > :not(.warn)")) return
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

  const own = course?.path === path ? course : undefined
  const settings = own && `/courses?course=${encodeURIComponent(own.id)}`
  const menu = (e: MouseEvent) =>
    openMenu(e, [
      !!settings && { label: t("courseSettings"), icon: Calendar, run: () => navigate(settings) },
      { label: t(pinned ? "unpin" : "pin"), icon: pinned ? PinOff : Pin, run: () => togglePin(path) },
      { label: t("rename"), icon: Pencil, run: () => void actions.rename(path) },
      { label: t("move"), icon: FolderInput, run: () => void actions.move(path) },
      outline.length > 1 && { label: t("outline"), icon: List, run: () => openMenu(e, outline.map((h) => ({ label: `${"\u2003".repeat(h.level - 1)}${h.text}`, run: () => jump(h.line) }))) },
      !!draft && !draft.theirs && { label: t("properties"), icon: SlidersHorizontal, run: () => setDescribing(true) },
      suggestions && { label: t("suggest"), icon: Sparkles, run: () => setSuggesting(true) },
      "line",
      { label: t("delete"), icon: Trash2, danger: true, run: () => void actions.remove(path) },
    ])
  const openPdf = (e: MouseEvent) => (pdfs.length === 1 ? setSide(pdfs[0].path) : openMenu(e, pdfs.map((f) => ({ label: nameOf(f.path).replace(/\.pdf$/i, ""), icon: BookOpenText, run: () => setSide(f.path) }))))

  const [day, left] = own?.exam ? examDay(t, locale, own.exam).split(/(?=, )/) : []
  const exam = settings && (
    <Link href={settings} className="btn bare" aria-label={t("courseSettings")}>
      <Calendar className="icon" />
      <span className="word">
        {day ? t("examOf", { name: day }) : t("enterExam")}
        {left}
      </span>
    </Link>
  )
  const gone = draft?.theirs?.hash === null
  const text = (
    <div className="in">
      <Bar title={titleOf(files, path)} path={[own ? { href: "/courses", name: t("courses") } : course ? { href: notePath(course.path), name: course.title } : { href: "/notes", name: t("notes") }]}>
        {isSaving && <span className="m fine late">{t("saving")}</span>}
        {!side && (
          <>
            {exam}
            {pdfs.length > 0 && !beside && (
              <button className="btn bare" onClick={openPdf} aria-label={t(phone ? "openPdf" : "pdfBeside")}>
                <BookOpenText className="icon" />
                <span className="word">{t("pdfBeside")}</span>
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
              {t(draft.notKept ? "notKept" : "notSaved")} {draft.failed instanceof ApiError && draft.failed.message}
            </span>
          </div>
        )
      )}
      <div ref={host} />
    </div>
  )

  if (side)
    return (
      <div className="note alone" onMouseDown={toEnd}>
        {text}
      </div>
    )
  return (
    <div className="note" onMouseDown={toEnd}>
      {text}
      {cards && <NoteCards path={path} cards={cards} waiting={waiting} outline={outline} stateOf={stateOf} onJump={(line) => jump(line)} onWrite={writeCard} />}
      <Refs backlinks={backlinks} mentions={mentions} onBeside={setSide} onLink={(m) => void api.linkMention(m.path, m.line, path).then(loadMeta).catch(tell)} />
      {describing && draft && <Properties text={draft.text} course={!!own} onSave={(now) => now !== draft.text && drafts.change(draft, now)} onClose={() => setDescribing(false)} />}
      {suggesting && <Generate path={path} onClose={() => setSuggesting(false)} />}
    </div>
  )
}

Later.is(Note)
