import { BookmarkPlus, FileText, Highlighter, Plus } from "lucide-react"
import { type KeyboardEvent, type MouseEvent, useCallback, useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { Link, useSearchParams } from "wouter"
import { Modal } from "../components/Dialog"
import { Bar } from "../components/Bar"
import { Empty } from "../components/Empty"
import { Pdf as Later } from "../components/Later"
import { Panel, usePanel } from "../components/Panel"
import { Cards } from "../components/icons"
import { useActions } from "../lib/actions"
import { api } from "../lib/api"
import { openMenu, say, tell } from "../lib/dialog"
import { mayBring, useVaultEvents } from "../lib/events"
import { type Highlight, parseHighlights } from "../lib/highlights"
import { useI18n } from "../lib/i18n"
import { usePhone } from "../lib/media"
import { nav } from "../lib/nav"
import { showPdf } from "../lib/pdf"
import { markByKey, markByMouse, marks, placesOf } from "../lib/pdftext"
import { goToBlock, pdfClosed, pdfOpened } from "../lib/spot"
import { drafts } from "../lib/unsaved"
import { byPath, coursePath, folderOf, nameOf, notePath, titleOf, useVault } from "../lib/vault"

interface Marked {
  text: string
  page: number
  x: number
  top: number
  bottom: number
}

const isNote = (path?: string | null): path is string => !!path && /\.md$/i.test(path)

/** Makes a card of marked text. The question is what is missing. */
function CardForm({ text, onClose, onSave }: { text: string; onClose: () => void; onSave: (card: { front: string; back: string }) => void }) {
  const { t } = useI18n()
  const [front, setFront] = useState("")
  const [back, setBack] = useState(text)
  const isReady = front.trim() && back.trim()
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || !isReady) return
    e.preventDefault()
    onSave({ front, back })
  }
  return (
    <Modal label={t("highlightCard")} onClose={onClose} onKeyDown={onKeyDown}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          onSave({ front, back })
        }}
      >
        <h2>{t("highlightCard")}</h2>
        <label className="field">
          <span>{t("question")}</span>
          <textarea className="input" data-first rows={2} value={front} onChange={(e) => setFront(e.target.value)} />
        </label>
        <label className="field">
          <span>{t("answer")}</span>
          <textarea className="input" rows={4} value={back} onChange={(e) => setBack(e.target.value)} />
        </label>
        <div className="acts">
          <button type="button" className="btn alt" onClick={onClose}>
            {t("cancel")}
          </button>
          <button className="btn" disabled={!isReady}>
            {t("save")}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function Pdf({ path, pane = "main" }: { path: string; pane?: "main" | "side" }) {
  const { t } = useI18n()
  const [params] = useSearchParams()
  const { files, courses, side: beside, setSide } = useVault()
  const actions = useActions()
  const host = useRef<HTMLDivElement>(null)
  const [pages, setPages] = useState(0)
  const [failed, setFailed] = useState(false)
  /** Goes up when the file may have come. */
  const came = useRef(0)
  const [marked, setMarked] = useState<Marked | null>(null)
  const [asCard, setAsCard] = useState(false)
  const [highlights, setHighlights] = useState<Highlight[]>([])
  const [linking, setLinking] = useState<string[]>([])
  const side = pane === "side"
  const phone = usePhone()
  const [panel, showsPanel, togglePanel] = usePanel()
  const own = path.replace(/\.pdf$/i, " highlights.md")
  const other = side ? nav.file : beside
  /** What is marked goes into the note that is open next to the PDF, otherwise into one of its own. */
  const target = isNote(other) ? other : own

  const loadHighlights = useCallback(async () => {
    const from = [...new Set((await api.backlinks(path)).map((b) => b.path))]
    setLinking(from)
    const all = await Promise.all(from.map(async (p) => parseHighlights((await api.file(p)).content, nameOf(path), p)))
    setHighlights(all.flat().sort((a, b) => a.page - b.page))
  }, [path])

  useEffect(() => {
    loadHighlights().catch(() => {})
  }, [loadHighlights])
  useVaultEvents((e) => {
    if (mayBring(e, path)) {
      came.current++
      setFailed(false)
    }
    if (e.type === "reconnect" || (e.type === "file" && isNote(e.path) && (e.path === target || linking.includes(e.path)))) loadHighlights().catch(() => {})
  })

  const go = useCallback((page: number) => host.current?.querySelector(`[data-page="${page}"]`)?.scrollIntoView({ block: "start" }), [])
  const coloured = useRef(new Map<HTMLElement, Range[]>())
  const kept = useRef(highlights)
  const colour = useCallback((el: HTMLElement) => {
    for (const range of coloured.current.get(el) ?? []) marks?.delete(range)
    const places = placesOf(el, kept.current.filter((h) => h.page === Number(el.dataset.page)))
    for (const range of places) marks?.add(range)
    coloured.current.set(el, places)
  }, [])
  useEffect(() => {
    kept.current = highlights
    host.current?.querySelectorAll<HTMLElement>("[data-page]:has(.textLayer)").forEach(colour)
  }, [highlights, colour])

  const wanted = side ? "" : (params.get("page") ?? "")
  useEffect(() => {
    const el = host.current
    if (!el || failed) return
    let close = () => {}
    const show = () => {
      const before = came.current
      close()
      close = showPdf(el, api.raw(path), {
        onReady: (n) => {
          setPages(n)
          const page = pdfOpened(path, go)
          if (page) go(page)
        },
        onDrawn: colour,
        // At once, so that the next event finds it.
        onError: () => (came.current > before ? show() : flushSync(() => setFailed(true))),
      })
    }
    show()
    const letGo = markByMouse(el)
    const all = coloured.current
    return () => {
      letGo()
      for (const range of [...all.values()].flat()) marks?.delete(range)
      all.clear()
      pdfClosed(path, go)
      close()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, failed, go])
  useEffect(() => {
    // Not again when somebody comes back to where they had scrolled.
    if (pages && wanted && !nav.places.has(nav.state.at)) go(Number(wanted))
  }, [pages, wanted, go])

  const tools = useRef<HTMLDivElement>(null)
  /** Whether the last text was marked with the keyboard, which then gets the focus back. */
  const byKey = useRef(false)
  const read = useCallback(() => {
    // The page can still be scrolling when the form for the card opens.
    if (asCard) return
    const s = window.getSelection()
    const text = s?.toString().replace(/\s+/g, " ").trim() ?? ""
    if (!s || !text || !host.current?.contains(s.anchorNode)) {
      // In WebKit nothing is marked any more once a button for it has the focus.
      if (!tools.current?.contains(document.activeElement)) setMarked(null)
      return
    }
    const range = s.getRangeAt(0)
    const page = range.startContainer.parentElement?.closest<HTMLElement>("[data-page]")
    const r = range.getBoundingClientRect()
    setMarked({ text, page: Number(page?.dataset.page ?? 1), x: r.left + r.width / 2, top: r.top, bottom: r.bottom })
  }, [asCard])
  useEffect(() => {
    // With a finger the selection changes by its handles, without any other event.
    const touch = matchMedia("(pointer: coarse)").matches
    let timer: ReturnType<typeof setTimeout>
    const later = () => {
      byKey.current = false
      clearTimeout(timer)
      timer = setTimeout(read, touch ? 300 : 0)
    }
    const type = touch ? "selectionchange" : "mouseup"
    document.addEventListener(type, later)
    const view = host.current?.closest(".view")
    view?.addEventListener("scroll", read, { passive: true })
    return () => {
      clearTimeout(timer)
      document.removeEventListener(type, later)
      view?.removeEventListener("scroll", read)
    }
  }, [read])

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === "Enter" && marked) tools.current?.querySelector("button")?.focus()
    else if (e.key === "Escape" && marked) {
      window.getSelection()?.removeAllRanges()
      setMarked(null)
      host.current?.focus({ preventScroll: true })
    } else if (e.target === host.current && markByKey(host.current, e)) read()
    else return
    byKey.current = true
    e.preventDefault()
  }

  const save = async (card?: { front: string; back: string }) => {
    if (!marked) return
    let block: string
    try {
      // The server writes into the same file, so what was typed goes first.
      await drafts.saveAll()
      block = (await api.highlight({ pdf: path, page: marked.page, text: marked.text, note: target, card })).blockId
    } catch (e) {
      return tell(e as Error)
    }
    say(t(card ? "cardAdded" : "added", { name: target === own ? t("highlights") : titleOf(files, target) }))
    goToBlock(target, block)
    setMarked(null)
    setAsCard(false)
    window.getSelection()?.removeAllRanges()
    if (byKey.current) requestAnimationFrame(() => host.current?.focus({ preventScroll: true }))
    byKey.current = false
    loadHighlights().catch(() => {})
  }

  const course = courses.find((c) => c.id && path.startsWith(`${c.id}/`))
  const title = nameOf(path).replace(/\.pdf$/i, "")
  const openNote = (e: MouseEvent) => {
    const near = files.filter((f) => f.kind === "note" && folderOf(f.path) === folderOf(path) && !linking.includes(f.path)).sort(byPath)
    const rank = (p: string) => (p === own ? 0 : 1)
    const notes = [...linking.filter(isNote).sort((a, b) => rank(a) - rank(b)), ...near.map((f) => f.path)]
    openMenu(e, [
      ...notes.map((p) => ({ label: p === own ? `${titleOf(files, p)}: ${t("highlights")}` : titleOf(files, p), icon: p === own ? BookmarkPlus : FileText, run: () => setSide(p) })),
      notes.length > 0 && "line",
      { label: t("newNote"), icon: Plus, run: () => void actions.newNote(folderOf(path), "side") },
    ])
  }

  if (failed)
    return (
      <Empty title={t("pdfFailed")} text={path}>
        <button className="btn" onClick={() => setFailed(false)}>
          {t("retry")}
        </button>
      </Empty>
    )

  const isCramped = marked && matchMedia("(pointer: coarse)").matches
  return (
    <div className={side ? "note pdf alone" : "note pdf"}>
      <div className="in">
        <Bar title={title} path={[course ? { href: coursePath(course.id), name: course.title } : { href: "/notes", name: t("notes") }]}>
          {pages > 0 && <span className="m fine word">{t("pageCount", { n: pages })}</span>}
          {!side && (
            <button className="btn bare" onClick={togglePanel} aria-pressed={showsPanel} aria-label={t("nMarks", { n: highlights.length })}>
              <Highlighter className="icon" />
              {phone ? highlights.length : t("nMarks", { n: highlights.length })}
            </button>
          )}
          {!side && !beside && (
            <button className="btn bare" onClick={openNote} aria-haspopup="menu" aria-label={t(phone ? "openNote" : "noteBeside")}>
              <FileText className="icon" />
              <span className="word">{t("noteBeside")}</span>
            </button>
          )}
        </Bar>
        <div ref={host} className="pdf-text" tabIndex={0} role="region" aria-label={t("pdfText")} onKeyDown={onKeyDown} />
      </div>
      {!side && (
        <Panel ref={panel} open={showsPanel} label={t("highlights")}>
          <h2>{highlights.length ? t("nMarks", { n: highlights.length }) : t("noMarks")}</h2>
          {highlights.length > 0 && (
            <div className="scroll">
              {highlights.map((h) => (
                <button key={`${h.path}:${h.line}`} className="pick-card" onClick={() => go(h.page)}>
                  <span>{h.text}</span>
                  <small>{t("page", { n: h.page })}</small>
                </button>
              ))}
            </div>
          )}
          <p className="m fine">{t("pdfNoMarks")}</p>
          {linking.includes(own) && !beside && (
            <Link href={notePath(own)} className="btn alt">
              {t("openAsNote")}
            </Link>
          )}
        </Panel>
      )}
      {marked && !asCard && (
        <div
          className="marking"
          ref={tools}
          onKeyDown={(e) => e.key === "Escape" && onKeyDown(e)}
          role="toolbar"
          style={{ left: Math.max(150, Math.min(window.innerWidth - 150, marked.x)), top: isCramped ? marked.bottom + 14 : Math.max(64, marked.top - 8), translate: isCramped ? "-50% 0" : "-50% -100%" }}
          onMouseDown={(e) => e.preventDefault()}
          onMouseUp={(e) => e.nativeEvent.stopImmediatePropagation()}
        >
          <button onClick={() => void save()}>
            <BookmarkPlus className="icon" />
            {t(target === own ? "highlightNote" : "toThisNote")}
          </button>
          <button onClick={() => setAsCard(true)}>
            <Cards className="icon" />
            {t("highlightCard")}
          </button>
        </div>
      )}
      {marked && asCard && <CardForm text={marked.text} onClose={() => setAsCard(false)} onSave={(card) => void save(card)} />}
    </div>
  )
}

Later.is(Pdf)
