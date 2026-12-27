import { type Backlink, type DueCard, decodeTarget } from "@gyrus/core"
import { EditorSelection, EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { useCallback, useEffect, useRef, useState } from "react"
import { Link, useLocation, useSearchParams } from "wouter"
import { Generate } from "../components/Generate"
import { Section } from "../components/Section"
import { detectIndent } from "../editor/outliner"
import { type Place, badgeFor, setBadges } from "../editor/preview"
import { editorExtensions } from "../editor/setup"
import { fromOutside, setText } from "../editor/sync"
import { takeFresh, useActions } from "../lib/actions"
import { ApiError, type Mention, api } from "../lib/api"
import { base } from "../lib/base"
import { tell } from "../lib/dialog"
import { type Draft, statusOf } from "../lib/drafts"
import { useVaultEvents } from "../lib/events"
import { useI18n } from "../lib/i18n"
import { renderInline } from "../lib/render"
import { tabs } from "../lib/tabs"
import { drafts, useDrafts } from "../lib/unsaved"
import { notePath, pdfPath, useVault } from "../lib/vault"

interface Heading {
  level: number
  text: string
  line: number
}

const outlineOf = (doc: string): Heading[] => {
  const out: Heading[] = []
  let fence = false
  doc.split(/\r?\n/).forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence
    const m = !fence && /^(#{1,6})\s+(.*?)(\s\^[\w-]+)?\s*$/.exec(l)
    if (m) out.push({ level: m[1].length, text: m[2], line: i })
  })
  return out
}

const snippet = (s: string) => renderInline(s.replace(/^[-*+]\s+(\[.\]\s+)?/, ""))

export function Note({ path, pane = "main" }: { path: string; pane?: "main" | "side" }) {
  const { t, locale } = useI18n()
  const { files, aliases, pins, togglePin, setSide } = useVault()
  const actions = useActions()
  const [, navigate] = useLocation()
  const [params] = useSearchParams()
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  /** What the editor was like when its tab was left: cursor, folds and what can be undone. */
  const kept = useRef<{ state: EditorState; focus: boolean } | null>(null)
  const owner = useRef<Draft | null>(null)
  const seen = useRef("#")
  const filesRef = useRef(files)
  const aliasesRef = useRef(aliases)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [notFound, setNotFound] = useState(false)
  const changes = useDrafts()
  const missing = notFound || !!draft?.missing
  const [backlinks, setBacklinks] = useState<Backlink[]>([])
  const [mentions, setMentions] = useState<Mention[]>([])
  const [cards, setCards] = useState<DueCard[]>([])
  const [outline, setOutline] = useState<Heading[]>([])
  const [now, setNow] = useState(0)
  useEffect(() => setNow(Date.now()), [cards])
  const side = pane === "side"

  useEffect(() => {
    filesRef.current = files
    aliasesRef.current = aliases
  }, [files, aliases])

  const loadMeta = useCallback(() => {
    api.cards(path).then(setCards, () => setCards([]))
    if (side) return
    api.backlinks(path).then(setBacklinks, () => setBacklinks([]))
    api.unlinked(path).then(setMentions, () => setMentions([]))
  }, [path, side])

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

  const jump = (line: number, focus = true) => {
    const v = view.current
    if (!v) return
    const l = v.state.doc.line(Math.min(v.state.doc.lines, line + 1))
    v.dispatch({ selection: EditorSelection.cursor(l.to), effects: EditorView.scrollIntoView(l.from, { y: "center" }) })
    if (focus) v.focus()
  }

  const show = useCallback((text: string, undoable: boolean) => view.current && setText(view.current, text, undoable), [])

  const openLink = useCallback(
    async (target: string, place: Place, isMarkdown = false) => {
      const show = (href: string) => (place === "tab" ? tabs.open(base + href, { background: true }) : navigate(href))
      if (target.startsWith("#")) return show(`/tag/${encodeURIComponent(target.slice(1))}`)
      if (/^[a-z]+:/i.test(target)) return void window.open(target, "_blank", "noopener")
      const link = decodeTarget(target)
      const found = await api.resolve(link, path, isMarkdown)
      const [name, first = ""] = link.split("#")
      const anchor = found.path ? (found.anchor.split("#")[1] ?? "") : first
      let p = found.path
      if (!p) p = (await api.create(name, `# ${name.split("/").pop()}\n\n`)).path
      if (/\.pdf$/i.test(p)) return show(`${pdfPath(p)}${anchor.startsWith("page=") ? `?${anchor}` : ""}`)
      if (place === "side") return setSide(p)
      show(`${notePath(p)}${anchor ? `?anchor=${encodeURIComponent(anchor)}` : ""}`)
    },
    [path, navigate, setSide],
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
      const old = kept.current
      const v = new EditorView({
        parent: host.current,
        state: old?.state ?? EditorState.create({
          doc: content,
          extensions: [
            editorExtensions({
              indent: detectIndent(content),
              placeholder: t("emptyNote"),
              env: { path, t: t as (k: string) => string },
              onLink: (...link) => void openRef.current(...link),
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
      if (old) show(content, false)
      drafts.attach(d, show)
      setDraft(d)
      close = () => {
        drafts.release(d, show)
        kept.current = { state: v.state, focus: v.hasFocus }
        v.destroy()
        view.current = null
      }
      if (d.cursor) {
        v.dispatch({ selection: d.cursor, scrollIntoView: true })
        v.focus()
        d.cursor = undefined
      } else if (old) {
        if (old.focus) v.focus()
      } else if (takeFresh(path)) {
        v.dispatch({ selection: { anchor: v.state.doc.length }, scrollIntoView: true })
        v.focus()
      }
    }
    const d = drafts.get(path)
    if (d) open(d)
    else drafts.load(path).then(open, () => setNotFound(true))
    return () => {
      cancelled = true
      close?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, missing])

  // Not again when the tab is only shown again.
  const spot = `${params.get("line") ?? ""}#${params.get("anchor") ?? ""}`
  useEffect(() => {
    if (!draft || side || spot === seen.current) return
    seen.current = spot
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

  useEffect(() => {
    const v = view.current
    if (!v) return
    const labels = { new: t("new").toLowerCase(), due: t("due").toLowerCase() }
    const byLine = new Map<number, DueCard[]>()
    for (const c of cards) byLine.set(c.line, [...(byLine.get(c.line) ?? []), c])
    const badges = [...byLine].map(([line, cs]) => {
      const soonest = cs.reduce((a, b) => (a.state === 0 ? b : b.state === 0 ? a : (a.due ?? "") < (b.due ?? "") ? a : b))
      return { line, ...badgeFor(soonest.state, soonest.due, locale, labels) }
    })
    v.dispatch({ effects: setBadges.of(badges) })
  }, [cards, locale, t, draft])

  useVaultEvents((e) => {
    if (e.type === "reviews") {
      api.cards(path).then(setCards, () => {})
      return
    }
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

  const crumbs = path.replace(/\.md$/i, "").split("/")
  const states = t("states").split(",")
  const pinned = pins.includes(path)

  if (missing) return <p className="p-10 text-muted">{t("notFound")}: {path}</p>

  const status = draft ? statusOf(draft) : "saved"
  const gone = draft?.theirs?.hash === null
  const action = "text-muted underline decoration-transparent decoration-2 underline-offset-4 hover:text-fg hover:decoration-signal"
  const dueHere = cards.filter((c) => c.state !== 0 && c.due && new Date(c.due).getTime() <= now).length

  const header = (
    <div className="mb-10 flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2 text-[14px]">
      <span className="min-w-0 truncate text-muted">
        {crumbs.slice(0, -1).map((c, i) => (
          <span key={i}>
            {c}
            <span className="px-1.5">/</span>
          </span>
        ))}
        <span className="text-fg">{crumbs[crumbs.length - 1]}</span>
        <span className={`ml-4 tabular-nums ${status === "conflict" ? "text-signal" : ""}`} aria-live="polite">
          {status === "saved" ? "" : status === "saving" ? t("saving") : status === "unsaved" ? t("unsaved") : t("conflictShort")}
        </span>
      </span>
      <span className="flex flex-wrap items-baseline gap-x-5">
        {side ? (
          <>
            <button className={action} onClick={() => navigate(notePath(path))}>
              {t("openFull")}
            </button>
            <button className={action} onClick={() => setSide(null)} aria-label={t("close")}>
              {t("close")}
            </button>
          </>
        ) : (
          <>
            {cards.length > 0 && (
              <button className={action} onClick={() => navigate(`/review?path=${encodeURIComponent(path)}`)}>
                {t("practiceN", { n: cards.length })}
              </button>
            )}
            <button className={action} onClick={() => togglePin(path)}>
              {pinned ? t("unpin") : t("pin")}
            </button>
            <button className={action} onClick={() => void actions.rename(path)} aria-label={t("rename")}>
              {t("renameShort")}
            </button>
            <button className={action} onClick={() => void actions.remove(path)}>
              {t("delete")}
            </button>
          </>
        )}
      </span>
    </div>
  )

  const alerts = draft && (draft.theirs || draft.failed) && (
    <div className="sticky top-0 z-10 mb-8 border-l-2 border-signal bg-bg py-2 pl-4 text-[16px]" role="alert">
      {draft.theirs ? (
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
          <span className="flex-1">{t(gone ? "deletedMeanwhile" : "conflict")}</span>
          <button className="link" onClick={() => drafts.keepMine(draft)}>
            {t("keepMine")}
          </button>
          <button className="link" onClick={() => drafts.takeTheirs(draft)}>
            {t(gone ? "discardMine" : "takeTheirs")}
          </button>
        </div>
      ) : (
        <>
          {t(draft.notKept ? "notKept" : "notSaved")} {draft.failed instanceof ApiError && draft.failed.message}
        </>
      )}
    </div>
  )

  if (side)
    return (
      <div className="px-8 pb-16 pt-6">
        {header}
        {alerts}
        <div ref={host} />
      </div>
    )

  return (
    <div className="mx-auto max-w-6xl px-5 pb-24 pt-8 sm:px-10">
      {header}
      <div className="2xl:grid 2xl:grid-cols-[minmax(0,48rem)_1fr] 2xl:gap-x-16">
        <div className="min-w-0 max-w-[48rem]">
          {alerts}
          <div ref={host} />
        </div>
        {outline.length > 2 && (
          <nav className="sticky top-8 hidden self-start pt-2 2xl:block" aria-label={t("outline")}>
            <ul className="space-y-1.5 border-l border-line text-[14px]">
              {outline.map((h) => (
                <li key={h.line} style={{ paddingLeft: `${0.9 + (h.level - 1) * 0.8}rem` }}>
                  <button onClick={() => jump(h.line)} className="text-left text-muted hover:text-fg" dangerouslySetInnerHTML={{ __html: renderInline(h.text) }} />
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>

      <div className="mt-24">
        <Section title={t("backlinks")} hint={backlinks.length ? t("nNotes", { n: new Set(backlinks.map((b) => b.path)).size }) : undefined}>
          {backlinks.length ? (
            <ul className="max-w-[60ch] space-y-6">
              {backlinks.map((b) => (
                <li key={`${b.path}:${b.line}`}>
                  <span className="flex items-baseline gap-4">
                    <Link href={`${notePath(b.path)}?line=${b.line}`} className="heading text-[19px] underline decoration-transparent decoration-2 underline-offset-4 hover:decoration-signal">
                      {b.title}
                    </Link>
                    <button onClick={() => setSide(b.path)} className="text-[13px] text-muted hover:text-signal">
                      {t("openSideShort")}
                    </button>
                  </span>
                  <p className="mt-1 text-muted [&_.katex]:text-[1em]" dangerouslySetInnerHTML={{ __html: snippet(b.text.replace(/\s\^[\w-]+$/, "")) }} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">{t("noBacklinks")}</p>
          )}
        </Section>
        {mentions.length > 0 && (
          <Section title={t("mentions")} hint={t("mentionsHint")}>
            <ul className="max-w-[60ch] space-y-6">
              {mentions.map((m) => (
                <li key={`${m.path}:${m.line}`}>
                  <span className="flex items-baseline gap-4">
                    <Link href={`${notePath(m.path)}?line=${m.line}`} className="heading text-[19px] underline decoration-transparent decoration-2 underline-offset-4 hover:decoration-signal">
                      {m.title}
                    </Link>
                    <button onClick={() => void api.linkMention(m.path, m.line, path).then(loadMeta).catch(tell)} className="text-[13px] text-muted hover:text-signal">
                      {t("linkIt")}
                    </button>
                  </span>
                  <p className="mt-1 text-muted" dangerouslySetInnerHTML={{ __html: snippet(m.text) }} />
                </li>
              ))}
            </ul>
          </Section>
        )}
        <Section title={t("cardsInNote")} hint={cards.length ? t("cardsHint", { n: cards.length, due: dueHere }) : undefined}>
          {cards.length ? (
            <ul className="max-w-[60ch]">
              {cards.map((c) => (
                <li key={c.key} className="grid grid-cols-[1fr_auto] items-baseline gap-6 py-1.5">
                  <button
                    className="min-w-0 truncate text-left hover:text-signal"
                    onClick={() => jump(c.line)}
                    dangerouslySetInnerHTML={{ __html: renderInline(c.front.replace(/<mark class="cloze">\[…\]<\/mark>/g, "[…]")) }}
                  />
                  <span className="text-[14px] tabular-nums text-muted">{states[c.state]}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">{t("noCards")}</p>
          )}
        </Section>
        <Generate path={path} />
      </div>
    </div>
  )
}
