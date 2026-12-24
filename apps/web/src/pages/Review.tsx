import type { DueCard } from "@gyrus/core"
import { useCallback, useEffect, useRef, useState } from "react"
import { Link, useLocation, useSearchParams } from "wouter"
import { api } from "../lib/api"
import { useI18n } from "../lib/i18n"
import { renderMarkdown } from "../lib/render"
import { notePath, useVault } from "../lib/vault"

function formatInterval(iso: string, from = Date.now()): string {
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
  const [error, setError] = useState("")
  const [canUndo, setCanUndo] = useState(false)
  const [started, setStarted] = useState(0)
  const [last, setLast] = useState(0)
  const shown = useRef(0)
  const card = queue?.[0]

  useEffect(() => {
    setQueue(null)
    setRatings([])
    setRevealed(false)
    let live = true
    api.due(course, notePathFilter).then((q) => live && setQueue(q), () => {})
    return () => {
      live = false
    }
  }, [course, notePathFilter])
  useEffect(() => {
    shown.current = Date.now()
  }, [card?.key])

  const chain = useRef(Promise.resolve())
  const run = useCallback((fn: () => Promise<void>) => {
    chain.current = chain.current.then(async () => {
      setBusy(true)
      setError("")
      try {
        await fn()
      } finally {
        setBusy(false)
      }
    }).catch((e: Error) => setError(e.message))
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
        setRevealed(false)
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

  const key = "font-sans text-[12px] text-muted"

  return (
    <div className="mx-auto flex min-h-full max-w-[52rem] flex-col px-5 pb-8 pt-8 sm:px-10">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 text-[15px]">
        <span className="flex flex-wrap gap-x-5 gap-y-1">
          {notePathFilter && <span className={pill(true)}>{notePathFilter.split("/").pop()!.replace(/\.md$/i, "")}</span>}
          <button onClick={() => setParams({})} className={pill(!course && !notePathFilter)}>
            {t("reviewAll")}
          </button>
          {courses.map((c) => (
            <button key={c.id} onClick={() => setParams({ course: c.id })} className={`whitespace-nowrap ${pill(course === c.id)}`}>
              {c.title}
            </button>
          ))}
        </span>
        <span className="flex items-baseline gap-5 text-muted">
          <span className="tabular-nums">{queue ? t("progress", { done, total }) : ""}</span>
          <button onClick={() => undo()} disabled={!canUndo} className="hover:text-fg disabled:opacity-40">
            {t("undo")} <kbd className={key}>U</kbd>
          </button>
        </span>
      </div>
      <div className="relative mt-4 h-px bg-line" role="progressbar" aria-valuenow={done} aria-valuemax={total}>
        <div className="absolute left-0 top-[-1px] h-[3px] bg-signal transition-[width] duration-300 motion-reduce:transition-none" style={{ width: total ? `${(done / total) * 100}%` : 0 }} />
      </div>

      {!queue ? null : !card ? (
        <div className="py-20">
          <p className="display text-[clamp(3rem,7vw,5.5rem)]">{done ? t("done") : t("nothingDueShort")}</p>
          <p className="mt-8 max-w-[38ch] text-[clamp(1.3rem,2.4vw,1.75rem)] leading-[1.3]">
            {done ? t("doneLine", { n: done, pct: `${recalled}%`, min: minutes }) : t("nothingDue")}
          </p>
          <div className="mt-10 flex gap-8 text-[17px]">
            <Link href="/" className="link">
              {t("today")}
            </Link>
            <Link href="/plan" className="link">
              {t("planner")}
            </Link>
          </div>
        </div>
      ) : (
        <div className="flex flex-1 flex-col">
          <article className="pt-14 max-md:flex-1 max-md:pt-10" onClick={() => !revealed && setRevealed(true)}>
            <p className="flex items-baseline justify-between gap-6 text-[14px] text-muted">
              <span className="truncate">{card.context}</span>
              <span className="shrink-0">{kinds[card.kind]}</span>
            </p>
            <div className="card-body mt-5 text-[clamp(1.6rem,3.2vw,2.4rem)] leading-[1.22] tracking-[-0.01em]" dangerouslySetInnerHTML={{ __html: renderMarkdown(card.front) }} />
            <div className="mt-12 min-h-32 border-t border-line pt-8">
              {revealed && <div className="card-body text-[clamp(1.25rem,2.3vw,1.7rem)] leading-[1.32]" dangerouslySetInnerHTML={{ __html: renderMarkdown(card.back) }} />}
            </div>
          </article>
          <div className="bg-bg pb-2 pt-4 max-md:sticky max-md:bottom-0">
            {!revealed ? (
              <button onClick={() => setRevealed(true)} className="flex w-full items-baseline justify-between bg-fg px-6 py-4 text-[18px] text-bg hover:bg-signal sm:w-auto sm:min-w-[20rem]">
                {t("showAnswer")} <kbd className="ml-8 font-sans text-[13px] opacity-60 max-sm:hidden">{t("space")}</kbd>
              </button>
            ) : (
              <div className="grid grid-cols-4 border-t border-fg">
                {labels.map((l, i) => {
                  const iso = card.intervals[(i + 1) as 1 | 2 | 3 | 4]
                  return (
                    <button key={l} disabled={busy} onClick={() => grade(i + 1)} className="group border-l border-line px-3 pb-3 pt-3.5 text-left first:border-l-0 first:pl-0 sm:px-5">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="heading text-[18px] group-hover:text-signal sm:text-[21px]">{l}</span>
                        <kbd className={key}>{i + 1}</kbd>
                      </span>
                      <span className="mt-1 block text-[14px] tabular-nums text-muted">
                        {formatInterval(iso)}
                        {capped(iso) && <span className="text-fg"> {t("beforeExam")}</span>}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
            {error && <p className="mt-5 text-[15px] text-signal" role="alert">{error}</p>}
            <p className="mt-5 flex flex-wrap justify-between gap-x-4 gap-y-1 text-[13px] text-muted max-sm:hidden">
              <span>{t("keysHint")}</span>
              <button onClick={edit} className="hover:text-fg">
                {t("editCard")} <kbd className={key}>E</kbd>
              </button>
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
