import type { Backlink, DueCard } from "@gyrus/core"
import { EditorSelection, EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { Layers, Maximize2, PanelRight, Pencil, Pin, PinOff, Trash2, X } from "lucide-react"
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react"
import { Link, useLocation, useSearchParams } from "wouter"
import { Generate } from "../components/Generate"
import { detectIndent } from "../editor/outliner"
import { badgeFor, setBadges } from "../editor/preview"
import { editorExtensions } from "../editor/setup"
import { ApiError, type Mention, api } from "../lib/api"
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

const snippet = (s: string) => renderInline(s.replace(/^[-*+]\s+(\[.\]\s+)?/, "").replace(/\s\^[\w-]+$/, ""))

function Panel({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="border-t border-line pt-3">
      <h2 className="label mb-3">
        {title} <span className="tabular-nums">{count || ""}</span>
      </h2>
      {children}
    </section>
  )
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button onClick={onClick} title={label} aria-label={label} className="text-muted hover:text-signal">
      {children}
    </button>
  )
}

export function Note({ path, pane = "main" }: { path: string; pane?: "main" | "side" }) {
  const { t, locale } = useI18n()
  const { files, aliases, pins, togglePin, side: sidePath, setSide, refresh } = useVault()
  const [, navigate] = useLocation()
  const [params] = useSearchParams()
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const hash = useRef<string | null>(null)
  const dirty = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const filesRef = useRef(files)
  const aliasesRef = useRef(aliases)
  const [status, setStatus] = useState<Status>("saved")
  const [missing, setMissing] = useState(false)
  const [conflict, setConflict] = useState<{ current: string; hash: string } | null>(null)
  const [backlinks, setBacklinks] = useState<Backlink[]>([])
  const [mentions, setMentions] = useState<Mention[]>([])
  const [cards, setCards] = useState<DueCard[]>([])
  const [outline, setOutline] = useState<Heading[]>([])
  const [ready, setReady] = useState(false)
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

  const save = useCallback(async () => {
    const v = view.current
    if (!v || !dirty.current) return
    const content = v.state.doc.toString()
    setStatus("saving")
    try {
      const r = await api.save(path, content, hash.current)
      hash.current = r.hash
      if (v.state.doc.toString() === content) {
        dirty.current = false
        setStatus("saved")
      } else setStatus("unsaved")
      setOutline(outlineOf(content))
      loadMeta()
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setConflict({ current: String(e.body.current ?? ""), hash: String(e.body.hash ?? "") })
        setStatus("conflict")
      } else setStatus("unsaved")
    }
  }, [path, loadMeta])

  const replaceDoc = (content: string, newHash: string) => {
    const v = view.current
    if (!v) return
    const head = Math.min(v.state.selection.main.head, content.length)
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: content }, selection: EditorSelection.cursor(head) })
    hash.current = newHash
    dirty.current = false
    setOutline(outlineOf(content))
    setStatus("saved")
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
    api.file(path).then(
      ({ content, hash: h }) => {
        if (cancelled || !host.current) return
        hash.current = h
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
      },
      () => setMissing(true),
    )
    loadMeta()
    return () => {
      cancelled = true
      clearTimeout(timer.current)
      if (dirty.current) void save()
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
    if (!e.hash || e.hash === hash.current) return
    api.file(path).then(({ content, hash: h }) => {
      if (dirty.current) setConflict({ current: content, hash: h })
      else replaceDoc(content, h)
      loadMeta()
    })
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

  const resolveConflict = async (mine: boolean) => {
    if (!conflict) return
    if (mine) {
      hash.current = conflict.hash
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
    const r = await api.rename(path, to).catch((e: Error) => (alert(e.message), null))
    if (!r) return
    refresh()
    if (side) setSide(r.path)
    else navigate(notePath(r.path), { replace: true })
  }

  const remove = async () => {
    if (!confirm(t("deleteConfirm"))) return
    dirty.current = false
    await api.trash(path)
    refresh()
    if (side) setSide(null)
    else navigate("/")
  }

  const crumbs = path.replace(/\.md$/i, "").split("/")
  const states = t("states").split(",")
  const pinned = pins.includes(path)

  if (missing) return <p className="p-10 text-muted">{t("notFound")}: {path}</p>

  const header = (
    <div className="mb-6 flex items-center justify-between gap-4 border-b border-line pb-2 text-[14px] text-muted">
      <span className="truncate">
        {crumbs.map((c, i) => (
          <span key={i}>
            {i > 0 && <span className="px-1.5">/</span>}
            <span className={i === crumbs.length - 1 ? "text-fg" : ""}>{c}</span>
          </span>
        ))}
      </span>
      <span className="flex shrink-0 items-center gap-3.5">
        <span className={`tabular-nums ${status === "conflict" ? "text-signal" : ""}`} aria-live="polite">
          {status === "saved" ? t("saved") : status === "saving" ? t("saving") : status === "unsaved" ? t("unsaved") : "!"}
        </span>
        {cards.length > 0 && (
          <IconButton label={t("practiceNote")} onClick={() => navigate(`/review?path=${encodeURIComponent(path)}`)}>
            <Layers size={15} />
          </IconButton>
        )}
        <IconButton label={pinned ? t("unpin") : t("pin")} onClick={() => togglePin(path)}>
          {pinned ? <PinOff size={15} /> : <Pin size={15} />}
        </IconButton>
        <IconButton label={t("rename")} onClick={() => void rename()}>
          <Pencil size={15} />
        </IconButton>
        <IconButton label={t("delete")} onClick={() => void remove()}>
          <Trash2 size={15} />
        </IconButton>
        {side ? (
          <>
            <IconButton label={t("openFull")} onClick={() => (setSide(null), navigate(notePath(path)))}>
              <Maximize2 size={15} />
            </IconButton>
            <IconButton label={t("close")} onClick={() => setSide(null)}>
              <X size={16} />
            </IconButton>
          </>
        ) : null}
      </span>
    </div>
  )

  const conflictBar = conflict && (
    <div className="mb-6 flex flex-wrap items-center gap-x-5 gap-y-2 border-l-2 border-signal bg-wash px-4 py-3 text-[15px]">
      <span className="flex-1">{t("conflict")}</span>
      <button className="link" onClick={() => void resolveConflict(true)}>
        {t("keepMine")}
      </button>
      <button className="link" onClick={() => void resolveConflict(false)}>
        {t("takeTheirs")}
      </button>
    </div>
  )

  if (side)
    return (
      <div className="px-6 pb-10 pt-6">
        {header}
        {conflictBar}
        <div ref={host} />
      </div>
    )

  return (
    <div className={`mx-auto grid max-w-[78rem] gap-x-12 px-5 pb-10 pt-6 sm:px-10 ${sidePath ? "min-[1800px]:grid-cols-[minmax(0,1fr)_18rem]" : "xl:grid-cols-[minmax(0,1fr)_18rem]"}`}>
      <div className="min-w-0">
        {header}
        {conflictBar}
        <div ref={host} className="max-w-[46rem]" />
      </div>
      <aside className={`mt-10 space-y-10 ${sidePath ? "max-[1799px]:hidden min-[1800px]:mt-0" : "xl:mt-0"}`}>
        {outline.length > 1 && (
          <Panel title={t("outline")}>
            <ul className="space-y-1 text-[14px]">
              {outline.map((h) => (
                <li key={h.line} style={{ paddingLeft: `${(h.level - 1) * 0.75}rem` }}>
                  <button onClick={() => jump(h.line)} className="text-left hover:text-signal" dangerouslySetInnerHTML={{ __html: renderInline(h.text) }} />
                </li>
              ))}
            </ul>
          </Panel>
        )}
        <Panel title={t("backlinks")} count={backlinks.length}>
          {backlinks.length ? (
            <ul className="space-y-3">
              {backlinks.map((b) => (
                <li key={`${b.path}:${b.line}`}>
                  <Link href={`${notePath(b.path)}?line=${b.line}`} className="link text-[15px]">
                    {b.title}
                  </Link>
                  <button onClick={() => setSide(b.path)} title={t("openSide")} aria-label={t("openSide")} className="ml-2 align-middle text-muted hover:text-signal">
                    <PanelRight size={13} />
                  </button>
                  <p className="mt-0.5 line-clamp-2 text-[13px] text-muted [&_.katex]:text-[1em]" dangerouslySetInnerHTML={{ __html: snippet(b.text) }} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[14px] text-muted">{t("noBacklinks")}</p>
          )}
        </Panel>
        {mentions.length > 0 && (
          <Panel title={t("mentions")} count={mentions.length}>
            <ul className="space-y-3">
              {mentions.map((m) => (
                <li key={`${m.path}:${m.line}`}>
                  <span className="flex items-baseline justify-between gap-3">
                    <Link href={`${notePath(m.path)}?line=${m.line}`} className="link truncate text-[15px]">
                      {m.title}
                    </Link>
                    <button onClick={() => void api.linkMention(m.path, m.line, path).then(loadMeta)} className="shrink-0 text-[12px] text-muted hover:text-signal">
                      {t("linkIt")}
                    </button>
                  </span>
                  <p className="mt-0.5 line-clamp-2 text-[13px] text-muted" dangerouslySetInnerHTML={{ __html: snippet(m.text) }} />
                </li>
              ))}
            </ul>
          </Panel>
        )}
        <Panel title={t("cardsInNote")} count={cards.length}>
          {cards.length ? (
            <ul className="divide-y divide-line border-y border-line">
              {cards.map((c) => (
                <li key={c.key} className="grid grid-cols-[1fr_auto] gap-3 py-2 text-[14px]">
                  <button
                    className="min-w-0 truncate text-left hover:text-signal"
                    onClick={() => jump(c.line)}
                    dangerouslySetInnerHTML={{ __html: renderInline(c.front.replace(/<mark class="cloze">\[…\]<\/mark>/g, "[…]")) }}
                  />
                  <span className={`tabular-nums text-[12px] ${c.state === 0 ? "text-muted" : "text-fg"}`}>{states[c.state]}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[14px] text-muted">{t("noCards")}</p>
          )}
        </Panel>
        <Generate path={path} />
      </aside>
    </div>
  )
}
