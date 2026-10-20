import type { DueCard } from "@gyrus/core"
import { Pencil, Undo2 } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { Link, useLocation, useSearchParams } from "wouter"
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

const pill = (on: boolean) => (on ? "text-fg underline decoration-signal decoration-2 underline-offset-4" : "text-muted hover:text-fg")

export function Review() {
  const { t } = useI18n()
  const { courses } = useVault()
  const [, navigate] = useLocation()
  const [params, setParams] = useSearchParams()
  const course = params.get("course") ?? undefined
  const notePathFilter = params.get("path") ?? undefined
  const [queue, setQueue] = useState<DueCard[] | null>(null)
  const [revealed, setRevealed] = useState(false)
  const [ratings, setRatings] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const [canUndo, setCanUndo] = useState(false)
  const [started, setStarted] = useState(0)
  const [last, setLast] = useState(0)
  const shown = useRef(0)
  const card = queue?.[0]

  const load = useCallback(() => api.due(course, notePathFilter).then(setQueue), [course, notePathFilter])
  useEffect(() => {
    setQueue(null)
    setRatings([])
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
        const at = Date.now()
        setStarted((s) => s || shown.current)
        setLast(at)
        setRatings((r) => [...r, rating])
        setCanUndo(true)
        const next = await api.due(course, notePathFilter)
        current.current = next[0]
        setQueue(next)
      }),
    [run, course, notePathFilter],
  )

  const undo = useCallback(
    () =>
      run(async () => {
        const r = await api.undo()
        if (r.card) {
          const back = r.card
          current.current = back
          setRatings((x) => x.slice(0, -1))
          setQueue((q) => [back, ...(q ?? []).filter((x) => x.key !== back.key)])
          setRevealed(true)
        }
        setCanUndo(false)
      }),
    [run],
  )

  const edit = useCallback(() => {
    const c = current.current
    if (c) navigate(`${notePath(c.path)}?line=${c.line}`)
  }, [navigate])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, [contenteditable]")) return
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault()
        if (!revealed) setRevealed(true)
        else grade(3)
      } else if (revealed && ["1", "2", "3", "4"].includes(e.key)) grade(Number(e.key))
      else if (e.key === "u" || e.key === "U") undo()
      else if (e.key === "e" || e.key === "E") edit()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [revealed, grade, undo, edit])

  const labels = [t("again"), t("hard"), t("good"), t("easy")]
  const kinds: Record<string, string> = { basic: t("kindBasic"), concept: t("kindConcept"), descriptor: t("kindDescriptor"), cloze: t("kindCloze"), list: t("kindList") }
  const active = courses.find((c) => c.id === course)
  const cardCourse = courses.find((c) => c.id === card?.course)
  const capped = (iso: string) => {
    if (!cardCourse?.examMode || !cardCourse.exam) return false
    const [y, m, d] = cardCourse.exam.split("-").map(Number)
    return Math.abs(new Date(iso).getTime() - (new Date(y, m - 1, d).getTime() - 86_400_000)) < 60_000
  }
  const done = ratings.length
  const total = done + (queue?.length ?? 0)
  const minutes = started ? Math.max(1, Math.round((last - started) / 60_000)) : 0
  const recalled = done ? Math.round((ratings.filter((r) => r > 1).length / done) * 100) : 0

  return (
    <div className="mx-auto flex min-h-full max-w-4xl flex-col px-5 pb-6 pt-8 sm:px-10">
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2 text-[15px] max-sm:[&>button]:whitespace-nowrap">
        <h1 className="heading mr-auto text-[28px] max-sm:w-full">{t("review")}</h1>
        {notePathFilter && <span className={pill(true)}>{notePathFilter.split("/").pop()!.replace(/\.md$/i, "")}</span>}
        <button onClick={() => setParams({})} className={pill(!course && !notePathFilter)}>
          {t("reviewAll")}
        </button>
        {courses.map((c) => (
          <button key={c.id} onClick={() => setParams({ course: c.id })} className={pill(course === c.id)}>
            {c.title}
          </button>
        ))}
      </div>
      <div className="relative mt-3 h-px bg-line" role="progressbar" aria-valuenow={done} aria-valuemax={total}>
        <div className="absolute inset-y-0 left-0 h-[3px] -translate-y-px bg-signal transition-[width] duration-300" style={{ width: total ? `${(done / total) * 100}%` : 0 }} />
      </div>
      <div className="flex items-center justify-between py-3 text-[14px] text-muted">
        <span className="tabular-nums">
          {queue ? `${queue.length} ${t("left")}` : ""}
          {done ? ` · ${done} ${t("reviewed")}` : ""}
        </span>
        <span className="flex items-center gap-5">
          {active?.examMode && active.exam && (
            <span className="max-sm:hidden">
              {t("examMode")} · {active.exam}
            </span>
          )}
          <button onClick={() => undo()} disabled={!canUndo} className="flex items-center gap-1.5 hover:text-fg disabled:opacity-40" title={`${t("undo")} (U)`}>
            <Undo2 size={14} /> {t("undo")}
          </button>
        </span>
      </div>

      {!queue ? null : !card ? (
        <div className="border-t border-line py-16">
          <p className="display text-[clamp(2.4rem,6vw,3.6rem)]">{done ? t("done") : t("nothingDue")}</p>
          {done > 0 && (
            <dl className="mt-10 grid max-w-xl grid-cols-3 gap-6 border-t border-line pt-4">
              {[
                [done, t("reviewed")],
                [`${recalled}%`, t("recalled")],
                [`${minutes} min`, t("time")],
              ].map(([v, l]) => (
                <div key={String(l)}>
                  <dd className="display text-[32px] tabular-nums">{v}</dd>
                  <dt className="mt-1 text-[14px] text-muted">{l}</dt>
                </div>
              ))}
            </dl>
          )}
          <div className="mt-10 flex gap-6">
            <Link href="/" className="link">
              {t("dashboard")}
            </Link>
            <Link href="/plan" className="link">
              {t("planner")}
            </Link>
          </div>
        </div>
      ) : (
        <div className="flex flex-1 flex-col">
          <article className="border-t border-line max-md:flex-1" onClick={() => !revealed && setRevealed(true)}>
            <div className="grid gap-x-10 gap-y-2 border-b border-line py-6 md:grid-cols-[9rem_1fr]">
              <div className="label">{t("question")}</div>
              <div className="min-w-0">
                <p className="mb-3 flex items-baseline justify-between gap-4 text-[13px] text-muted">
                  <span className="truncate">{card.context}</span>
                  <span className="shrink-0">{kinds[card.kind]}</span>
                </p>
                <div className="card-body text-[24px] leading-snug sm:text-[28px]" dangerouslySetInnerHTML={{ __html: renderMarkdown(card.front) }} />
              </div>
            </div>
            <div className="grid min-h-28 gap-x-10 gap-y-2 py-6 md:grid-cols-[9rem_1fr]">
              <div className="label">{t("answer")}</div>
              {revealed && <div className="card-body min-w-0 text-[20px] leading-snug sm:text-[22px]" dangerouslySetInnerHTML={{ __html: renderMarkdown(card.back) }} />}
            </div>
          </article>
          <div className="bg-bg pb-1 pt-2 max-md:sticky max-md:bottom-0 md:mt-2">
            {!revealed ? (
              <button onClick={() => setRevealed(true)} className="flex w-full items-center justify-center gap-3 border border-fg bg-fg py-4 text-[17px] text-bg hover:border-signal hover:bg-signal">
                {t("showAnswer")} <kbd className="font-sans text-[13px] opacity-70">{t("space")}</kbd>
              </button>
            ) : (
              <div className="grid grid-cols-4 border-l border-t border-line">
                {labels.map((l, i) => (
                  <button key={l} disabled={busy} onClick={() => grade(i + 1)} className="group border-b border-r border-line px-2 py-3 text-left hover:bg-wash sm:px-4">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={`font-[650] [font-stretch:108%] group-hover:text-signal ${i === 2 ? "underline decoration-line decoration-2 underline-offset-4" : ""}`}>{l}</span>
                      <kbd className="font-sans text-[12px] text-muted">{i + 1}</kbd>
                    </span>
                    <span className="mt-0.5 block text-[13px] tabular-nums text-muted">
                      {formatInterval(card.intervals[(i + 1) as 1 | 2 | 3 | 4])}
                      {capped(card.intervals[(i + 1) as 1 | 2 | 3 | 4]) && <span className="text-signal"> · {t("beforeExam")}</span>}
                    </span>
                  </button>
                ))}
              </div>
            )}
            <p className="mt-3 flex flex-wrap justify-between gap-x-4 gap-y-1 text-[12px] text-muted max-sm:hidden">
              <span>{t("keysHint")}</span>
              <button onClick={edit} className="flex items-center gap-1 hover:text-fg">
                <Pencil size={12} /> {t("editCard")} <kbd className="font-sans">E</kbd>
              </button>
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
