import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react"
import { Link, useLocation, useSearchParams } from "wouter"
import { api } from "../lib/api"
import { useVaultEvents } from "../lib/events"
import { useI18n } from "../lib/i18n"
import { renderMarkdown } from "../lib/render"
import { ReviewSession } from "../lib/review"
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

/** Not if the side pane, the menu or a window lies on top. */
const isOnTop = (page: HTMLElement) => {
  const main = page.closest("main")!
  const { left, top, width, height } = main.getBoundingClientRect()
  return main.contains(document.elementFromPoint(left + width / 2, top + height / 2))
}

export function Review() {
  const { t } = useI18n()
  const { courses } = useVault()
  const [, navigate] = useLocation()
  const [params, setParams] = useSearchParams()
  const course = params.get("course") ?? undefined
  const notePathFilter = params.get("path") ?? undefined
  const session = useMemo(() => new ReviewSession(api, course, notePathFilter), [course, notePathFilter])
  const { queue, revealed, done: answers, unsure, busy, error } = useSyncExternalStore(session.subscribe, () => session.state)
  const { grade, undo, reveal } = session
  const page = useRef<HTMLDivElement>(null)
  const card = queue?.[0]

  useEffect(() => void session.refresh(), [session])
  useVaultEvents((e) => {
    if (e.type === "reviews") void session.refresh()
  })

  const edit = useCallback(() => {
    if (card) navigate(`${notePath(card.path)}?line=${card.line}`)
  }, [navigate, card])

  // Enter and space belong to a focused button, but not to the one that was clicked last.
  const clicked = useRef<Element | null>(null)
  useEffect(() => {
    clicked.current = document.activeElement
    const onPointer = (e: PointerEvent) => void (clicked.current = (e.target as Element).closest("button, a"))
    window.addEventListener("pointerdown", onPointer)
    return () => window.removeEventListener("pointerdown", onPointer)
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (e.key === "Tab") clicked.current = null
      if (e.metaKey || e.ctrlKey || e.altKey || target.closest("input, textarea, [contenteditable]") || !isOnTop(page.current!)) return
      if (e.key === " " || e.key === "Enter") {
        const button = target.closest(e.key === " " ? "button" : "button, a")
        if (button && button !== clicked.current) return
        e.preventDefault()
        if (session.state.revealed) void grade(3)
        else reveal()
      } else if (["1", "2", "3", "4"].includes(e.key)) void grade(Number(e.key))
      else if (e.key === "u" || e.key === "U") void undo()
      else if (e.key === "e" || e.key === "E") edit()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [session, reveal, grade, undo, edit])

  const labels = [t("again"), t("hard"), t("good"), t("easy")]
  const kinds: Record<string, string> = { basic: t("kindBasic"), concept: t("kindConcept"), descriptor: t("kindDescriptor"), cloze: t("kindCloze"), list: t("kindList") }
  const cardCourse = courses.find((c) => c.id === card?.course)
  const capped = (iso: string) => {
    if (!cardCourse?.examMode || !cardCourse.exam) return false
    const [y, m, d] = cardCourse.exam.split("-").map(Number)
    return Math.abs(new Date(iso).getTime() - (new Date(y, m - 1, d).getTime() - 86_400_000)) < 60_000
  }
  const done = answers.length
  const total = done + (queue?.length ?? 0)
  const minutes = done ? Math.max(1, Math.round((answers[done - 1].to - answers[0].from) / 60_000)) : 0
  const recalled = done ? Math.round((answers.filter((a) => a.rating > 1).length / done) * 100) : 0

  const key = "font-sans text-[12px] text-muted"
  const alert = error && <p className="mt-5 text-[15px] text-signal" role="alert">{error === "graded" ? t("gradedElsewhere") : error}</p>

  return (
    <div ref={page} className="mx-auto flex min-h-full max-w-[52rem] flex-col px-5 pb-8 pt-8 sm:px-10">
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
          <button onClick={() => void undo()} disabled={!done && !unsure} className="hover:text-fg disabled:opacity-40">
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
          {alert}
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
          <article className="pt-14 max-md:flex-1 max-md:pt-10" onClick={reveal}>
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
              <button onClick={reveal} className="flex w-full items-baseline justify-between bg-fg px-6 py-4 text-[18px] text-bg hover:bg-signal sm:w-auto sm:min-w-[20rem]">
                {t("showAnswer")} <kbd className="ml-8 font-sans text-[13px] opacity-60 max-sm:hidden">{t("space")}</kbd>
              </button>
            ) : (
              <div className="grid grid-cols-4 border-t border-fg">
                {labels.map((l, i) => {
                  const iso = card.intervals[(i + 1) as 1 | 2 | 3 | 4]
                  return (
                    <button key={l} disabled={busy} onClick={(e) => void (e.detail ? session.tap(i + 1) : grade(i + 1))} className="group border-l border-line px-3 pb-3 pt-3.5 text-left first:border-l-0 first:pl-0 sm:px-5">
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
            {alert}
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
