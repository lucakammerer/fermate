import type { Backlink, DueCard } from "@gyrus/core"
import { EditorSelection, EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { useCallback, useEffect, useRef, useState } from "react"
import { Link, useLocation, useSearchParams } from "wouter"
import { detectIndent } from "../editor/outliner"
import { badgeFor, setBadges } from "../editor/preview"
import { editorExtensions } from "../editor/setup"
import { Generate } from "../components/Generate"
import { ApiError, api } from "../lib/api"
import { useVaultEvents } from "../lib/events"
import { useI18n } from "../lib/i18n"
import { renderInline } from "../lib/render"
import { fileHref, notePath, useVault } from "../lib/vault"

type Status = "saved" | "saving" | "unsaved" | "conflict"

export function Note({ path }: { path: string }) {
  const { t, locale } = useI18n()
  const { files } = useVault()
  const [, navigate] = useLocation()
  const [params] = useSearchParams()
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const hash = useRef<string | null>(null)
  const dirty = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const filesRef = useRef(files)
  const [status, setStatus] = useState<Status>("saved")
  const [missing, setMissing] = useState(false)
  const [conflict, setConflict] = useState<{ current: string; hash: string } | null>(null)
  const [backlinks, setBacklinks] = useState<Backlink[]>([])
  const [cards, setCards] = useState<DueCard[]>([])
  const [ready, setReady] = useState(false)

  useEffect(() => {
    filesRef.current = files
  }, [files])

  const loadMeta = useCallback(() => {
    api.backlinks(path).then(setBacklinks, () => setBacklinks([]))
    api.cards(path).then(setCards, () => setCards([]))
  }, [path])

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
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: content }, selection: EditorSelection.cursor(head), annotations: [] })
    hash.current = newHash
    dirty.current = false
    setStatus("saved")
  }

  useEffect(() => {
    let cancelled = false
    api.file(path).then(
      ({ content, hash: h }) => {
        if (cancelled || !host.current) return
        hash.current = h
        const v = new EditorView({
          parent: host.current,
          state: EditorState.create({
            doc: content,
            extensions: [
              editorExtensions({
                indent: detectIndent(content),
                placeholder: t("emptyNote"),
                names: () =>
                  filesRef.current
                    .filter((f) => f.kind !== "asset")
                    .map((f) => ({ label: f.kind === "note" ? f.path.split("/").pop()!.replace(/\.md$/i, "") : f.path.split("/").pop()!, detail: f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "" })),
              }),
              EditorView.updateListener.of((u) => {
                if (!u.docChanged || !u.transactions.some((tr) => tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move") || tr.isUserEvent("indent") || tr.isUserEvent("undo") || tr.isUserEvent("redo"))) return
                dirty.current = true
                setStatus("unsaved")
                clearTimeout(timer.current)
                timer.current = setTimeout(() => void save(), 700)
              }),
              EditorView.domEventHandlers({
                click: (e) => {
                  const el = e.target as HTMLElement
                  const wl = el.closest<HTMLElement>(".cm-wikilink")
                  const md = el.closest<HTMLElement>(".cm-mdlink")
                  if (wl?.dataset.target) {
                    void api.resolve(wl.dataset.target, path).then((r) => {
                      if (r.path) navigate(fileHref({ path: r.path, kind: /\.pdf$/i.test(r.path) ? "pdf" : "note" }))
                      else void api.create(wl.dataset.target!.split("#")[0], `# ${wl.dataset.target!.split("#")[0]}\n\n`).then((c) => navigate(notePath(c.path)))
                    })
                    return true
                  }
                  const href = md?.dataset.href
                  if (href) {
                    if (/^https?:/.test(href)) window.open(href, "_blank", "noopener")
                    else void api.resolve(decodeURI(href), path).then((r) => r.path && navigate(fileHref({ path: r.path, kind: /\.pdf$/i.test(r.path) ? "pdf" : "note" })))
                    return true
                  }
                  return false
                },
              }),
            ],
          }),
        })
        view.current = v
        setReady(true)
        const line = Number(params.get("line"))
        if (line >= 0 && params.has("line")) {
          const l = v.state.doc.line(Math.min(v.state.doc.lines, line + 1))
          v.dispatch({ selection: EditorSelection.cursor(l.to), effects: EditorView.scrollIntoView(l.from, { y: "center" }) })
          v.focus()
        }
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
      api.backlinks(path).then(setBacklinks, () => {})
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
    const flush = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault()
        clearTimeout(timer.current)
        void save()
      }
    }
    window.addEventListener("keydown", flush)
    return () => window.removeEventListener("keydown", flush)
  }, [save])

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

  const crumbs = path.replace(/\.md$/i, "").split("/")
  const states = t("states").split(",")

  if (missing) return <p className="p-10 text-muted">{t("notFound")}: {path}</p>

  return (
    <div className="mx-auto grid max-w-[78rem] gap-x-12 px-5 pb-10 pt-6 sm:px-10 xl:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="min-w-0">
        <div className="mb-6 flex items-center justify-between gap-4 border-b border-line pb-2 text-[14px] text-muted">
          <span className="truncate">
            {crumbs.map((c, i) => (
              <span key={i}>
                {i > 0 && <span className="px-1.5">/</span>}
                <span className={i === crumbs.length - 1 ? "text-fg" : ""}>{c}</span>
              </span>
            ))}
          </span>
          <span className={`shrink-0 tabular-nums ${status === "conflict" ? "text-signal" : ""}`} aria-live="polite">
            {status === "saved" ? t("saved") : status === "saving" ? t("saving") : status === "unsaved" ? t("unsaved") : "!"}
          </span>
        </div>
        {conflict && (
          <div className="mb-6 flex flex-wrap items-center gap-x-5 gap-y-2 border-l-2 border-signal bg-wash px-4 py-3 text-[15px]">
            <span className="flex-1">{t("conflict")}</span>
            <button className="link" onClick={() => void resolveConflict(true)}>
              {t("keepMine")}
            </button>
            <button className="link" onClick={() => void resolveConflict(false)}>
              {t("takeTheirs")}
            </button>
          </div>
        )}
        <div ref={host} className="max-w-[46rem]" />
      </div>
      <aside className="mt-10 space-y-10 xl:mt-0">
        <section className="border-t border-line pt-3">
          <h2 className="label mb-3">
            {t("backlinks")} <span className="tabular-nums">{backlinks.length || ""}</span>
          </h2>
          {backlinks.length ? (
            <ul className="space-y-3">
              {backlinks.map((b) => (
                <li key={`${b.path}:${b.line}`}>
                  <Link href={`${notePath(b.path)}?line=${b.line}`} className="link text-[15px]">
                    {b.title}
                  </Link>
                  <p className="mt-0.5 line-clamp-2 text-[13px] text-muted [&_.katex]:text-[1em]" dangerouslySetInnerHTML={{ __html: renderInline(b.text.replace(/^[-*+]\s+(\[.\]\s+)?/, "").replace(/\s\^[\w-]+$/, "")) }} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[14px] text-muted">{t("noBacklinks")}</p>
          )}
        </section>
        <section className="border-t border-line pt-3">
          <h2 className="label mb-3">
            {t("cardsInNote")} <span className="tabular-nums">{cards.length || ""}</span>
          </h2>
          {cards.length ? (
            <ul className="divide-y divide-line border-y border-line">
              {cards.map((c) => (
                <li key={c.key} className="grid grid-cols-[1fr_auto] gap-3 py-2 text-[14px]">
                  <button
                    className="min-w-0 truncate text-left hover:text-signal"
                    onClick={() => {
                      const v = view.current
                      if (!v) return
                      const l = v.state.doc.line(Math.min(v.state.doc.lines, c.line + 1))
                      v.dispatch({ selection: EditorSelection.cursor(l.to), effects: EditorView.scrollIntoView(l.from, { y: "center" }) })
                      v.focus()
                    }}
                    dangerouslySetInnerHTML={{ __html: renderInline(c.front.replace(/<mark class="cloze">\[…\]<\/mark>/g, "[…]")) }}
                  />
                  <span className={`tabular-nums text-[12px] ${c.state === 0 ? "text-muted" : "text-fg"}`}>{states[c.state]}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[14px] text-muted">{t("noCards")}</p>
          )}
        </section>
        <Generate path={path} />
      </aside>
    </div>
  )
}
