import type { Backlink, DueCard } from "@gyrus/core"
import { EditorSelection, EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { useCallback, useEffect, useRef, useState } from "react"
import { Link, useLocation, useSearchParams } from "wouter"
import { Generate } from "../components/Generate"
import { Section } from "../components/Section"
import { keepLineBreaks } from "../editor/lines"
import { detectIndent } from "../editor/outliner"
import { badgeFor, setBadges } from "../editor/preview"
import { editorExtensions } from "../editor/setup"
import { ApiError, type Mention, api } from "../lib/api"
import { type Draft, dropDraft, follow, keepDraft, readDraft } from "../lib/drafts"
import { useVaultEvents } from "../lib/events"
import { useI18n } from "../lib/i18n"
import { renderInline } from "../lib/render"
import { notePath, pdfPath, useVault } from "../lib/vault"

type Status = "saved" | "saving" | "unsaved" | "conflict"

interface Heading {
  level: number
  text: string
  line: number
}

/** Saves and reads of a note one after the other, as each needs the hash of the one before, also when the note is closed and opened again. */
const queues = new Map<string, Promise<void>>()
const inTurn = (path: string, step: () => Promise<void>) => {
  const turn = (queues.get(path) ?? Promise.resolve()).then(step)
  queues.set(path, turn)
  return turn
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
  const { files, aliases, pins, togglePin, setSide, refresh } = useVault()
  const [, navigate] = useLocation()
  const [params] = useSearchParams()
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  /** The note as it was last read or saved. */
  const disk = useRef<{ content: string; hash: string | null }>({ content: "", hash: null })
  const dirty = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  /** What this page has put into the browser last. */
  const draft = useRef<Draft | null>(null)
  const filesRef = useRef(files)
  const aliasesRef = useRef(aliases)
  const [status, setStatus] = useState<Status>("saved")
  const [error, setError] = useState("")
  const [missing, setMissing] = useState(false)
  const [conflict, setConflict] = useState<{ current: string; hash: string } | null>(null)
  const [backlinks, setBacklinks] = useState<Backlink[]>([])
  const [mentions, setMentions] = useState<Mention[]>([])
  const [cards, setCards] = useState<DueCard[]>([])
  const [outline, setOutline] = useState<Heading[]>([])
  const [ready, setReady] = useState(false)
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

  const keep = useCallback((v: EditorView, place: string) => {
    const next = { content: keepLineBreaks(disk.current.content, v.state.doc.toString()), hash: disk.current.hash }
    if (keepDraft(place, next)) draft.current = next
  }, [])

  const settle = useCallback(() => {
    dirty.current = false
    dropDraft(path, draft.current)
  }, [path])

  const save = useCallback(() => {
    const v = view.current
    if (v && dirty.current) keep(v, path)
    const write = async () => {
      if (!v || !dirty.current) return
      const doc = v.state.doc
      const content = keepLineBreaks(disk.current.content, doc.toString())
      setStatus("saving")
      try {
        const r = await api.save(path, content, disk.current.hash).catch((e) => {
          // An earlier save got there, but its answer did not come back.
          if (e instanceof ApiError && e.status === 409 && e.body.current === content) return { hash: String(e.body.hash) }
          throw e
        })
        disk.current = { content, hash: r.hash }
        setError("")
        setConflict(null)
        if (v.state.doc.eq(doc)) {
          settle()
          setStatus("saved")
        } else setStatus("unsaved")
        setOutline(outlineOf(content))
        loadMeta()
      } catch (e) {
        // "Load theirs" was clicked meanwhile.
        if (!dirty.current) return
        if (e instanceof ApiError && e.status === 409) {
          setConflict({ current: String(e.body.current ?? ""), hash: String(e.body.hash ?? "") })
          setStatus("conflict")
        } else {
          setError((e as Error).message)
          setStatus("unsaved")
        }
      }
    }
    return inTurn(path, write)
  }, [path, loadMeta, keep, settle])

  const replaceDoc = (content: string, hash: string) => {
    const v = view.current
    if (!v) return
    const doc = v.state.toText(content)
    const head = Math.min(v.state.selection.main.head, doc.length)
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: doc }, selection: EditorSelection.cursor(head) })
    disk.current = { content, hash }
    settle()
    setOutline(outlineOf(content))
    setStatus("saved")
    setError("")
  }

  const jump = (line: number, focus = true) => {
    const v = view.current
    if (!v) return
    const l = v.state.doc.line(Math.min(v.state.doc.lines, line + 1))
    v.dispatch({ selection: EditorSelection.cursor(l.to), effects: EditorView.scrollIntoView(l.from, { y: "center" }) })
    if (focus) v.focus()
  }

  const openLink = useCallback(
    async (target: string, inSide: boolean) => {
      if (target.startsWith("#")) return navigate(`/tag/${encodeURIComponent(target.slice(1))}`)
      if (/^[a-z]+:/i.test(target)) return void window.open(target, "_blank", "noopener")
      const [rawName, anchor = ""] = target.split("#")
      let name = rawName
      try {
        name = decodeURI(rawName)
      } catch {
        // keep as typed
      }
      let p = name ? (await api.resolve(name, path)).path : path
      if (!p) p = (await api.create(name, `# ${name.split("/").pop()}\n\n`)).path
      if (/\.pdf$/i.test(p)) return navigate(`${pdfPath(p)}${anchor.startsWith("page=") ? `?${anchor}` : ""}`)
      if (inSide) return setSide(p)
      navigate(`${notePath(p)}${anchor ? `?anchor=${encodeURIComponent(anchor)}` : ""}`)
    },
    [path, navigate, setSide],
  )
  const openRef = useRef(openLink)
  useEffect(() => {
    openRef.current = openLink
  }, [openLink])

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      if (cancelled) return
      const file = await api.file(path).catch(() => null)
      if (cancelled || !host.current) return
      if (!file) return setMissing(true)
      const kept = readDraft(path)
      const unsaved = kept !== null && kept.content !== file.content
      const { content, hash } = unsaved ? kept : file
      disk.current = { content, hash }
      draft.current = kept
      dirty.current = unsaved
      setOutline(outlineOf(content))
      const v = new EditorView({
        parent: host.current,
        state: EditorState.create({
          doc: content,
          extensions: [
            editorExtensions({
              indent: detectIndent(content),
              placeholder: t("emptyNote"),
              env: { path, t: t as (k: string) => string },
              onLink: (target, inSide) => void openRef.current(target, inSide),
              names: () => [
                ...filesRef.current
                  .filter((f) => f.kind !== "asset")
                  .map((f) => ({ label: f.kind === "note" ? f.path.split("/").pop()!.replace(/\.md$/i, "") : f.path.split("/").pop()!, detail: f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "" })),
                ...Object.entries(aliasesRef.current).map(([a, p]) => ({ label: a, detail: `→ ${p.replace(/\.md$/i, "")}` })),
              ],
            }),
            EditorView.updateListener.of((u) => {
              if (!u.docChanged || !u.transactions.some((tr) => tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move") || tr.isUserEvent("indent") || tr.isUserEvent("undo") || tr.isUserEvent("redo"))) return
              dirty.current = true
              setStatus("unsaved")
              clearTimeout(timer.current)
              timer.current = setTimeout(() => void save(), 700)
            }),
          ],
        }),
      })
      view.current = v
      setReady(true)
      const anchor = params.get("anchor")
      const lines = content.split(/\r?\n/)
      const line = params.has("line")
        ? Number(params.get("line"))
        : anchor?.startsWith("^")
          ? lines.findIndex((l) => l.trimEnd().endsWith(` ${anchor}`))
          : anchor
            ? lines.findIndex((l) => new RegExp(`^#{1,6}\\s+${anchor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i").test(l))
            : -1
      if (!side && line >= 0) jump(line)
      // Shows the conflict if the note has changed since.
      if (unsaved) void save()
      else settle()
    }
    void inTurn(path, load)
    loadMeta()
    return () => {
      cancelled = true
      clearTimeout(timer.current)
      void save()
      view.current?.destroy()
      view.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])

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
  }, [cards, locale, t, ready])

  useVaultEvents((e) => {
    if (e.type === "moved") {
      const place = e.placeOf(path)
      if (!place) return
      if (view.current && dirty.current) keep(view.current, place)
      dirty.current = false
      if (side) setSide(place)
      else navigate(notePath(place), { replace: true })
      return
    }
    if (e.type === "reviews") {
      api.cards(path).then(setCards, () => {})
      return
    }
    if (e.type !== "file") return
    if (e.path !== path) {
      if (!side) api.backlinks(path).then(setBacklinks, () => {})
      return
    }
    if (e.deleted) {
      setMissing(true)
      return
    }
    // The event of an own save can arrive before its answer, or after a later save.
    const read = async () => {
      if (!e.hash || e.hash === disk.current.hash) return
      const file = await api.file(path).catch(() => null)
      if (!file || file.hash === disk.current.hash) return
      // The answer to a save tells if this is a conflict.
      if (dirty.current) void save()
      else replaceDoc(file.content, file.hash)
      loadMeta()
    }
    void inTurn(path, read)
  })

  useEffect(() => {
    if (side) return
    const flush = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault()
        clearTimeout(timer.current)
        void save()
      }
    }
    window.addEventListener("keydown", flush)
    return () => window.removeEventListener("keydown", flush)
  }, [save, side])

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void save()
    }
    document.addEventListener("visibilitychange", onHide)
    return () => document.removeEventListener("visibilitychange", onHide)
  }, [save])

  const resolveConflict = async (mine: boolean) => {
    if (!conflict) return
    if (mine) {
      disk.current = { content: conflict.current, hash: conflict.hash }
      setConflict(null)
      dirty.current = true
      await save()
    } else {
      replaceDoc(conflict.current, conflict.hash)
      setConflict(null)
    }
  }

  const rename = async () => {
    const to = prompt(t("renamePrompt"), path.replace(/\.md$/i, ""))?.trim()
    if (!to || to === path.replace(/\.md$/i, "")) return
    await save()
    // The page of the old path would take what could not be saved with it.
    if (dirty.current) return
    const r = await api.rename(path, to).catch((e: Error) => (alert(e.message), null))
    if (!r) return
    refresh()
    follow((p) => (p === path ? r.path : undefined))
  }

  const remove = async () => {
    if (!confirm(t("deleteConfirm"))) return
    const r = await api.trash(path).catch((e: Error) => (alert(e.message), null))
    if (!r) return
    settle()
    refresh()
    if (side) setSide(null)
    else navigate("/")
  }

  const crumbs = path.replace(/\.md$/i, "").split("/")
  const states = t("states").split(",")
  const pinned = pins.includes(path)

  if (missing) return <p className="p-10 text-muted">{t("notFound")}: {path}</p>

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
      <span className="flex shrink-0 flex-wrap items-baseline gap-x-5">
        {side ? (
          <>
            <button className={action} onClick={() => (setSide(null), navigate(notePath(path)))}>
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
            <button className={action} onClick={() => void rename()} aria-label={t("rename")}>
              {t("renameShort")}
            </button>
            <button className={action} onClick={() => void remove()}>
              {t("delete")}
            </button>
          </>
        )}
      </span>
    </div>
  )

  const conflictBar = conflict && (
    <div className="mb-8 flex flex-wrap items-baseline gap-x-6 gap-y-2 border-l-2 border-signal py-1 pl-4 text-[16px]">
      <span className="flex-1">{t("conflict")}</span>
      <button className="link" onClick={() => void resolveConflict(true)}>
        {t("keepMine")}
      </button>
      <button className="link" onClick={() => void resolveConflict(false)}>
        {t("takeTheirs")}
      </button>
    </div>
  )

  const errorBar = error && (
    <p className="mb-8 border-l-2 border-signal py-1 pl-4 text-[16px]" role="alert">
      {error}
    </p>
  )

  if (side)
    return (
      <div className="px-8 pb-16 pt-6">
        {header}
        {conflictBar}
        {errorBar}
        <div ref={host} />
      </div>
    )

  return (
    <div className="mx-auto max-w-6xl px-5 pb-24 pt-8 sm:px-10">
      {header}
      <div className="2xl:grid 2xl:grid-cols-[minmax(0,48rem)_1fr] 2xl:gap-x-16">
        <div className="min-w-0 max-w-[48rem]">
          {conflictBar}
          {errorBar}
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
                    <button onClick={() => void api.linkMention(m.path, m.line, path).then(loadMeta).catch((e: Error) => alert(e.message))} className="text-[13px] text-muted hover:text-signal">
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
