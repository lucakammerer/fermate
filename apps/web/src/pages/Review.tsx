import type { DueCard } from "@gyrus/core"
import { Undo2 } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { Link, useSearchParams } from "wouter"
import { api } from "../lib/api"
import { useI18n } from "../lib/i18n"
import { renderMarkdown } from "../lib/render"
import { notePath, useVault } from "../lib/vault"

export function formatInterval(iso: string, from = Date.now()): string {
  const m = Math.max(1, Math.round((new Date(iso).getTime() - from) / 60_000))
  if (m < 60) return `${m}m`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h`
  const d = Math.round(h / 24)
  if (d < 31) return `${d}d`
  const mo = Math.round(d / 30.4)
  return mo < 12 ? `${mo}mo` : `${(d / 365).toFixed(1)}y`
}

export function Review() {
  const { t } = useI18n()
  const { courses } = useVault()
  const [params, setParams] = useSearchParams()
  const course = params.get("course") ?? undefined
  const [queue, setQueue] = useState<DueCard[] | null>(null)
  const [revealed, setRevealed] = useState(false)
  const [count, setCount] = useState(0)
  const [busy, setBusy] = useState(false)
  const [canUndo, setCanUndo] = useState(false)
  const shown = useRef(0)
  const card = queue?.[0]

  const load = useCallback(() => api.due(course).then(setQueue), [course])
  useEffect(() => {
    setQueue(null)
    setCount(0)
    void load()
  }, [load])
  useEffect(() => {
    shown.current = Date.now()
    setRevealed(false)
  }, [card?.key])

  const chain = useRef(Promise.resolve())
  const run = useCallback((fn: () => Promise<void>) => {
    chain.current = chain.current.then(async () => {
      setBusy(true)
      try {
        await fn()
      } finally {
        setBusy(false)
      }
    })
  }, [])
  const current = useRef(card)
  useEffect(() => {
    current.current = card
  }, [card])

  const grade = useCallback(
    (rating: number) =>
      run(async () => {
        const c = current.current
        if (!c) return
        await api.grade(c.key, rating, Date.now() - shown.current)
        setCount((n) => n + 1)
        setCanUndo(true)
        const next = await api.due(course)
        current.current = next[0]
        setQueue(next)
      }),
    [run, course],
  )

  const undo = useCallback(
    () =>
      run(async () => {
        const r = await api.undo()
        if (r.card) {
          const back = r.card
          current.current = back
          setCount((c) => Math.max(0, c - 1))
          setQueue((q) => [back, ...(q ?? []).filter((x) => x.key !== back.key)])
          setRevealed(true)
        }
        setCanUndo(false)
      }),
    [run],
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, [contenteditable]")) return
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault()
        if (!revealed) setRevealed(true)
        else grade(3)
      } else if (revealed && ["1", "2", "3", "4"].includes(e.key)) grade(Number(e.key))
      else if (e.key === "u" || e.key === "U") undo()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [revealed, grade, undo])

  const labels = [t("again"), t("hard"), t("good"), t("easy")]
  const active = courses.find((c) => c.id === course)

  return (
    <div className="mx-auto flex min-h-full max-w-4xl flex-col px-5 pb-8 pt-8 sm:px-10">
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2 border-b border-line pb-3 text-[15px] max-sm:[&>button]:whitespace-nowrap">
        <h1 className="heading mr-auto text-[28px] max-sm:w-full">{t("review")}</h1>
        <button onClick={() => setParams({})} className={!course ? "text-fg underline decoration-signal decoration-2 underline-offset-4" : "text-muted hover:text-fg"}>
          {t("reviewAll")}
        </button>
        {courses.map((c) => (
          <button
            key={c.id}
            onClick={() => setParams({ course: c.id })}
            className={course === c.id ? "text-fg underline decoration-signal decoration-2 underline-offset-4" : "text-muted hover:text-fg"}
          >
            {c.title}
          </button>
        ))}
      </div>
      <div className="flex items-center justify-between py-3 text-[14px] text-muted">
        <span className="tabular-nums">
          {queue ? `${queue.length} ${t("left")}` : ""}
          {count ? ` · ${count} ${t("reviewed")}` : ""}
        </span>
        <span className="flex items-center gap-4">
          {active?.examMode && active.exam && (
            <span>
              {t("examMode")} · {active.exam}
            </span>
          )}
          <button onClick={() => undo()} disabled={!canUndo} className="flex items-center gap-1.5 hover:text-fg disabled:opacity-40" title={`${t("undo")} (U)`}>
            <Undo2 size={14} /> {t("undo")} <kbd className="font-sans text-[12px]">U</kbd>
          </button>
        </span>
      </div>

      {!queue ? null : !card ? (
        <div className="grid flex-1 place-content-center py-24 text-center">
          <p className="display text-[44px]">{count ? t("done") : t("nothingDue")}</p>
          {count > 0 && <p className="mt-3 text-muted">{t("doneHint", { n: count })}</p>}
          <Link href="/" className="link mx-auto mt-8">
            {t("dashboard")}
          </Link>
        </div>
      ) : (
        <div className="flex flex-1 flex-col">
          <article className="flex-1 border-t border-line">
            <div className="grid gap-x-10 gap-y-2 border-b border-line py-6 md:grid-cols-[9rem_1fr]">
              <div className="label">{t("question")}</div>
              <div className="min-w-0">
                <p className="mb-3 text-[13px] text-muted">
                  <Link href={`${notePath(card.path)}?line=${card.line}`} className="hover:text-fg">
                    {card.context}
                  </Link>
                </p>
                <div className="card-body text-[24px] leading-snug sm:text-[28px]" dangerouslySetInnerHTML={{ __html: renderMarkdown(card.front) }} />
              </div>
            </div>
            <div className="grid gap-x-10 gap-y-2 py-6 md:grid-cols-[9rem_1fr]">
              <div className="label">{t("answer")}</div>
              {revealed ? (
                <div className="card-body min-w-0 text-[20px] leading-snug sm:text-[22px]" dangerouslySetInnerHTML={{ __html: renderMarkdown(card.back) }} />
              ) : (
                <div className="h-8" />
              )}
            </div>
          </article>
          <div className="sticky bottom-0 bg-bg pb-2 pt-3">
            {!revealed ? (
              <button onClick={() => setRevealed(true)} className="flex w-full items-center justify-center gap-3 border border-fg bg-fg py-4 text-[17px] text-bg hover:border-signal hover:bg-signal">
                {t("showAnswer")} <kbd className="font-sans text-[13px] opacity-70">{t("space")}</kbd>
              </button>
            ) : (
              <div className="grid grid-cols-4 border-l border-t border-line">
                {labels.map((l, i) => (
                  <button
                    key={l}
                    disabled={busy}
                    onClick={() => grade(i + 1)}
                    className="group border-b border-r border-line px-2 py-3 text-left hover:bg-wash sm:px-4"
                  >
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="font-[650] [font-stretch:108%] group-hover:text-signal">{l}</span>
                      <kbd className="font-sans text-[12px] text-muted">{i + 1}</kbd>
                    </span>
                    <span className="mt-0.5 block text-[13px] tabular-nums text-muted">{formatInterval(card.intervals[(i + 1) as 1 | 2 | 3 | 4])}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
