import type { SearchHit } from "@gyrus/core"
import { useEffect, useMemo, useRef, useState } from "react"
import { useLocation } from "wouter"
import { api } from "../lib/api"
import { useI18n } from "../lib/i18n"
import { renderInline } from "../lib/render"
import { useTheme } from "../lib/theme"
import { fileHref, notePath, useVault } from "../lib/vault"

interface Item {
  id: string
  group: string
  title: string
  hint?: string
  html?: string
  lead?: boolean
  run: () => void
}

function score(q: string, s: string): number {
  const a = q.toLowerCase()
  const b = s.toLowerCase()
  if (b.includes(a)) return 100 - b.indexOf(a)
  let i = 0
  for (const ch of b) if (ch === a[i]) i++
  return i === a.length ? 10 : -1
}

const snippet = (s: string) =>
  renderInline(
    s
      .replace(/\{\{(?:c\d+::)?|\}\}/g, "")
      .replace(/[<>&](?![<>])/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)
      .replace(/\[\[\[/g, "<b>")
      .replace(/\]\]\]/g, "</b>"),
  )

export function Palette({ onClose, onHelp }: { onClose: () => void; onHelp: () => void }) {
  const { t, toggle } = useI18n()
  const [, toggleTheme] = useTheme()
  const { files, refresh } = useVault()
  const [, navigate] = useLocation()
  const [q, setQ] = useState("")
  const [hits, setHits] = useState<SearchHit[]>([])
  const [sel, setSel] = useState(0)
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (q.trim().length < 2) {
      setHits([])
      return
    }
    const id = setTimeout(() => api.search(q, 12).then(setHits, () => setHits([])), 90)
    return () => clearTimeout(id)
  }, [q])

  const items = useMemo(() => {
    const go = (href: string) => () => {
      navigate(href)
      onClose()
    }
    const commands: Item[] = [
      { id: "c-dash", group: t("commands"), title: `${t("goTo")} ${t("dashboard")}`, run: go("/") },
      { id: "c-review", group: t("commands"), title: t("startReview"), run: go("/review") },
      { id: "c-courses", group: t("commands"), title: `${t("goTo")} ${t("courses")}`, run: go("/courses") },
      { id: "c-plan", group: t("commands"), title: `${t("goTo")} ${t("planner")}`, run: go("/plan") },
      {
        id: "c-daily",
        group: t("commands"),
        title: t("daily"),
        run: () => void api.daily().then((r) => (refresh(), navigate(notePath(r.path)), onClose())),
      },
      { id: "c-help", group: t("commands"), title: t("shortcuts"), run: onHelp },
      { id: "c-theme", group: t("commands"), title: t("toggleTheme"), run: () => (toggleTheme(), onClose()) },
      { id: "c-lang", group: t("commands"), title: t("toggleLanguage"), run: () => (toggle(), onClose()) },
    ]
    const pages: Item[] = files
      .filter((f) => f.kind !== "asset")
      .map((f) => ({ f, s: q ? Math.max(score(q, f.title), score(q, f.path)) : 0 }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, q ? 8 : 6)
      .map(({ f }) => ({ id: `p-${f.path}`, group: t("pages"), title: f.title, hint: f.path, run: go(fileHref(f)) }))
    const results: Item[] = hits.map((h) => ({
      id: `r-${h.path}-${h.line}`,
      group: t("results"),
      title: h.title,
      hint: h.path,
      html: snippet(h.snippet),
      lead: true,
      run: go(`${notePath(h.path)}?line=${h.line}`),
    }))
    const cmds = q ? commands.filter((c) => score(q, c.title) >= 0) : commands
    const query: Item[] = q.trim()
      ? [
          { id: "q-search", group: t("commands"), title: `${t("searchAll")} "${q.trim()}"`, run: go(`/search?q=${encodeURIComponent(q.trim())}`) },
          { id: "q-capture", group: t("commands"), title: `${t("capture")}: ${q.trim()}`, run: () => void api.append("Inbox.md", `- ${q.trim()}`).then(() => (refresh(), onClose())) },
        ]
      : []
    return [...pages, ...results, ...cmds, ...query]
  }, [files, hits, q, t, navigate, onClose, onHelp, refresh, toggle, toggleTheme])

  useEffect(() => setSel(0), [q])
  useEffect(() => {
    list.current?.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: "nearest" })
  }, [sel])

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") setSel((s) => Math.min(items.length - 1, s + 1))
    else if (e.key === "ArrowUp") setSel((s) => Math.max(0, s - 1))
    else if (e.key === "Enter") items[sel]?.run()
    else if (e.key === "Escape") onClose()
    else return
    e.preventDefault()
  }

  let last = ""
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-ink/30 px-3 pt-[12vh] dark:bg-black/40" onMouseDown={onClose}>
      <div className="w-full max-w-2xl border border-line bg-bg" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label={t("search")}>
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKey}
          placeholder={t("searchPlaceholder")}
          className="w-full border-b border-fg bg-transparent px-5 py-4 text-[21px] outline-none placeholder:text-muted"
          aria-label={t("search")}
        />
        <ul ref={list} className="max-h-[58vh] overflow-y-auto pb-2">
          {items.map((it, i) => {
            const head = it.group !== last ? it.group : ""
            last = it.group
            return (
              <li key={it.id}>
                {head && <div className="label px-5 pb-1 pt-4 text-[13px]">{head}</div>}
                <button
                  data-i={i}
                  onMouseMove={() => setSel(i)}
                  onClick={it.run}
                  className={`flex w-full items-baseline justify-between gap-6 border-l-2 px-5 py-2 text-left ${i === sel ? "border-signal bg-wash" : "border-transparent"}`}
                >
                  {it.lead && it.html ? (
                    <span className="min-w-0 truncate text-[16px] text-fg/80 [&_b]:font-[650] [&_b]:text-fg" dangerouslySetInnerHTML={{ __html: it.html }} />
                  ) : (
                    <span className="min-w-0 truncate text-[16px]">{it.title}</span>
                  )}
                  <span className="shrink-0 truncate text-[13px] text-muted">{it.lead ? it.title : (it.hint?.replace(/\.md$/i, "") ?? "")}</span>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
