import { type Course, type DueCard, apiUrl, dayBeforeExam } from "@fermate/core"
import { CircleHelp, Ellipsis, GraduationCap, Pencil, Undo2 } from "lucide-react"
import { type CSSProperties, type MouseEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { useLocation, useSearchParams } from "wouter"
import { Bar } from "../components/Bar"
import { Empty } from "../components/Empty"
import { Wait } from "../components/Wait"
import { Cards } from "../components/icons"
import { useActions } from "../lib/actions"
import { api, known as asked } from "../lib/api"
import { type MenuItem, openHelp, openMenu, say } from "../lib/dialog"
import { useVaultEvents } from "../lib/events"
import { type T, percent, useI18n } from "../lib/i18n"
import { usePhone } from "../lib/media"
import { answerComes, cardComes, cardGoes, goes, play, rises } from "../lib/motion"
import { nav } from "../lib/nav"
import { renderMarkdown } from "../lib/render"
import { ReviewSession, progress } from "../lib/review"
import { drafts } from "../lib/unsaved"
import { coursePath, fileHref, notePath, titleOf, useVault } from "../lib/vault"
import "./review.css"

function interval(t: T, locale: string, iso: string, inDays = false): string {
  const minutes = Math.round((new Date(iso).getTime() - Date.now()) / 60_000)
  const hours = Math.round(minutes / 60)
  const days = Math.round(hours / 24)
  const months = Math.round(days / 30.4)
  if (minutes < 2) return t("soon")
  if (minutes < 60) return t("minutes", { n: minutes })
  if (hours < 24) return t("hours", { n: hours })
  if (days < 31 || inDays) return t("days", { n: days })
  if (months < 12) return t("months", { n: months })
  const years = Math.round(days / 36.5) / 10
  return years === 1 ? t("years", { n: 1 }) : t("years", { n: years.toLocaleString(locale) })
}

const isCapped = (iso: string, course?: Course) => !!course?.examMode && !!course.exam && Math.abs(new Date(iso).getTime() - dayBeforeExam(course.exam).getTime()) < 60_000

/** What was just typed can change the cards, and an answer must not reach the note before it. */
const known = <T,>(url: string) => (drafts.isSaved ? asked<T>(url) : undefined)

/** Not if a window lies on top. */
const isOnTop = (page: HTMLElement) => {
  const main = page.closest("main")!
  const { left, top, width, height } = main.getBoundingClientRect()
  return main.contains(document.elementFromPoint(left + width / 2, top + height / 2))
}

/** Lists, tables and long texts are smaller than a question and start on the left. */
const isLong = (md: string) => md.length > 180 || /\n|^\s*(?:[-*+|>]|\d+\.)\s|```/.test(md)

/** The first card stands there, the next ones come and go. */
function Sheet({ session, card, where, revealed, isFirst, onClick }: { session: ReviewSession; card?: DueCard; where: string; revealed: boolean; isFirst: boolean; onClick: (e: MouseEvent) => void }) {
  const sheet = useRef<HTMLElement>(null)
  const question = useRef<HTMLHeadingElement>(null)
  const answer = useRef<HTMLDivElement>(null)
  const was = useRef(revealed)
  useLayoutEffect(() => {
    const el = sheet.current!
    const { n } = session.state.turn
    if (!isFirst) cardComes(el, session.state.turn.in)
    return () => {
      if (session.state.turn.n !== n) cardGoes(el, session.state.turn.out)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useLayoutEffect(() => {
    if (revealed && !was.current) answerComes(sheet.current!, question.current!, answer.current!)
    was.current = revealed
  }, [revealed])
  return (
    <article ref={sheet} className="sheet" data-card onClick={onClick}>
      {card && (
        <>
          <p className="m fine">{where}</p>
          <div className="text">
            <h1 ref={question} className={`card-body${isLong(card.front) ? " long" : card.front.length > 80 ? " mid" : ""}`} dangerouslySetInnerHTML={{ __html: renderMarkdown(card.front) }} />
            {revealed && <div ref={answer} className={`ans card-body${isLong(card.back) ? " long" : ""}`} dangerouslySetInnerHTML={{ __html: renderMarkdown(card.back) }} />}
          </div>
        </>
      )}
    </article>
  )
}

/** What is below the card: the button for the answer, then the grades. */
function Controls({ session, card, course }: { session: ReviewSession; card: DueCard; course?: Course }) {
  const { t, locale } = useI18n()
  const ref = useRef<HTMLDivElement>(null)
  const grades = [1, 2, 3, 4] as const
  // Two answers that both say "in 2 months" can be weeks apart.
  const inDays = new Set(grades.map((r) => interval(t, locale, card.intervals[r]))).size < grades.length
  useLayoutEffect(() => {
    const el = ref.current!
    rises(el.children, { from: "translateY(14px) scale(0.96)", ms: 420, ease: "sp", delay: 70, step: 28 })
    return () => void goes(el, { opacity: 0, transform: "scale(0.97)" }, 90)
  }, [])
  return (
    <div ref={ref} className="rate">
      {grades.map((r) => (
        <button key={r} title={[r, isCapped(card.intervals[r], course) && t("beforeExam")].filter((x) => x).join(": ")} onClick={(e) => void (e.detail ? session.tap(r) : session.grade(r))}>
          {t(({ 1: "again", 2: "hard", 3: "good", 4: "easy" } as const)[r])}
          <span>{interval(t, locale, card.intervals[r], inDays)}</span>
        </button>
      ))}
    </div>
  )
}

function ShowAnswer({ moves, onClick }: { moves: boolean; onClick: () => void }) {
  const { t } = useI18n()
  const ref = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    if (moves) play(el, { opacity: 0 }, { opacity: 1 }, 160, "ease-out", { delay: 70 })
    return () => void goes(el, { opacity: 0, transform: "scale(0.97)" }, 90)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <button ref={ref} className="btn big wide" title={t("space")} onClick={onClick}>
      {t("showAnswer")}
    </button>
  )
}

/** The last visit. Going back to it, as after a look into the note, goes on where it was. */
let last: { of: string; session: ReviewSession } | undefined
document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && last?.session.keep())
window.addEventListener("pagehide", () => last?.session.keep())

export function Review() {
  const { t } = useI18n()
  const { courses, files, stats, offline, refresh } = useVault()
  const actions = useActions()
  const [, navigate] = useLocation()
  const [params] = useSearchParams()
  const course = params.get("course") ?? undefined
  const path = params.get("path") ?? undefined
  const of = JSON.stringify([course, path])
  const session = useMemo(() => (last?.of === of && (nav.state.came === "history" || last.session.state.unsure) ? last.session : new ReviewSession(api, course, path, known<DueCard[]>(apiUrl("/api/due", { course, path })))), [of, course, path])
  const state = useSyncExternalStore(session.subscribe, () => session.state)
  const { queue, revealed, done: answers, unsure, busy, error, turn } = state
  const { grade, undo, reveal } = session
  const page = useRef<HTMLDivElement>(null)
  const card = queue?.[0]
  const isCutOff = !queue && (offline || error === "offline")
  const phone = usePhone()
  const [first] = useState({ session, n: turn.n })

  useEffect(() => {
    last = { of, session }
    // What was just typed can still be on its way, and it can change the cards.
    void drafts.saveAll().then(session.refresh)
    return () => {
      if (session.state.busy) void session.settled().then(() => session.state.unsure && say(t("answerLeft")))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [of, session])
  useVaultEvents((e) => {
    if (e.type === "reviews" || e.type === "reconnect") void session.refresh()
  })

  const edit = useCallback(() => {
    if (card) navigate(`${notePath(card.path)}?line=${card.line}`)
  }, [navigate, card])

  /** Back to where it was started. */
  const stop = useCallback(() => (nav.state.at ? history.back() : navigate(path ? notePath(path) : course === undefined ? "/" : coursePath(course), { replace: true })), [navigate, path, course])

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
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z" && isOnTop(page.current!)) {
        e.preventDefault()
        return void undo()
      }
      if (e.metaKey || e.ctrlKey || e.altKey || target.closest("input, textarea, [contenteditable]") || !isOnTop(page.current!)) return
      if (e.key === " " || e.key === "Enter") {
        const button = target.closest(e.key === " " ? "button" : "button, a")
        if (!session.state.queue?.length || (button && button !== clicked.current)) return
        e.preventDefault()
        if (session.state.revealed) void grade(3)
        else reveal()
      } else if (["1", "2", "3", "4"].includes(e.key)) void grade(Number(e.key))
      else if (e.key === "u" || e.key === "U") void undo()
      else if (e.key === "e" || e.key === "E") edit()
      else if (e.key === "Escape") stop()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [session, reveal, grade, undo, edit, stop])

  /** A link on a card leads to its note. Going back, the review goes on. */
  const onCard = (e: MouseEvent) => {
    if (!card) return
    const link = (e.target as Element).closest("a")
    if (!link) return reveal()
    const to = link.dataset.wikilink ?? link.getAttribute("href")!
    if (/^[a-z]+:/i.test(to)) return void (link.target = "_blank")
    e.preventDefault()
    void api.resolve(link.dataset.wikilink ? to : decodeURIComponent(to), card.path, !link.dataset.wikilink).then((r) => {
      const file = files.find((f) => f.path === r.path)
      if (file) navigate(fileHref(file))
    }, () => {})
  }

  const { done, total, back } = progress(state)
  const isEmpty = queue && !card && !answers.length && stats?.total === 0
  const isEnd = queue && !card && !busy && !isEmpty
  const undoable = answers.length > 0 || !!unsure
  const scopes: MenuItem[] = [
    ...(course || path ? [{ label: t("reviewAll"), icon: Cards, run: () => navigate("/review", { replace: true }) }] : []),
    ...courses.filter((c) => c.id !== course && c.id).map((c) => ({ label: t("reviewOnly", { name: c.title }), icon: GraduationCap, run: () => navigate(`/review?course=${encodeURIComponent(c.id)}`, { replace: true }) })),
  ]
  const top = (
    <header data-fade>
      <Bar title={t("review")} />
      <div>
        {!isEnd && (
          <button className="btn alt" onClick={stop}>
            {t("stopReview")}
          </button>
        )}
      </div>
      {/* One that comes back is on its half way. */}
      <div className="bar" role="progressbar" aria-label={t("review")} aria-valuenow={done} aria-valuemax={total}>
        <i style={{ "--part": total ? (done + back / 2) / total : 0 } as CSSProperties} />
      </div>
      <div className="m">
        {total > 0 && t("progress", { done, total })}
        <button className="btn bare" title={`${t("undo")} (U)`} aria-label={t("undo")} disabled={!undoable} onClick={() => void undo()}>
          <Undo2 className="icon" />
        </button>
        <button className="btn bare" aria-label={t("more")} aria-haspopup="menu" onClick={(e) => openMenu(e, [!!card && { label: t("editCard"), icon: Pencil, run: edit }, !phone && { label: t("shortcuts"), icon: CircleHelp, run: openHelp }, scopes.length > 0 && "line", ...scopes])}>
          <Ellipsis className="icon" />
        </button>
      </div>
    </header>
  )
  const mine = courses.find((c) => c.id === card?.course)
  const behind = (queue?.length ?? 0) - 1

  return (
    <div ref={page} className="study">
      {top}
      <div className="desk-top">
        {isEmpty ? (
          <Empty title={t("noCardsYet")} text={t("noCardsYetText")}>
            <button className="btn" onClick={() => void actions.newNote()}>
              {t("newNote")}
            </button>
          </Empty>
        ) : isCutOff ? (
          <Empty title={t("offlineTitle")} text={t("noAnswer")}>
            <button className="btn" onClick={() => (refresh(), void session.refresh())}>
              {t("retry")}
            </button>
          </Empty>
        ) : (
          <div className="pile">
            <div className={behind > 1 ? "under two" : "under two gone"} data-fade />
            <div className={behind > 0 ? "under" : "under gone"} data-fade />
            {card || !queue ? (
              <Sheet
                key={`${of} ${turn.n}`}
                session={session}
                card={card}
                where={card ? [mine?.title, ...card.context.split(" › ")].filter((x) => x).join(", ") || titleOf(files, card.path) : ""}
                revealed={revealed}
                isFirst={session !== first.session || turn.n === first.n}
                onClick={onCard}
              />
            ) : isEnd ? (
              <End answers={answers} course={course} path={path} moves={turn.n !== first.n} onClose={stop} />
            ) : (
              <Wait />
            )}
          </div>
        )}
      </div>
      <div className="act" data-fade>
        {error && !isCutOff && (
          <p className="warn" role="alert">
            <span>{error === "graded" ? t("gradedElsewhere") : error === "offline" ? t("answerLost") : error === "demo_busy" ? t("demoBusy") : /not found/i.test(error) ? t("cardGone") : error}</span>
          </p>
        )}
        {card && revealed ? <Controls session={session} card={card} course={mine} /> : (card || (!queue && !isCutOff)) && <ShowAnswer moves={turn.n !== first.n} onClick={reveal} />}
      </div>
    </div>
  )
}

/** Nothing is left to study. The one button leads back to where it was started. */
function End({ answers, course, path, moves, onClose }: { answers: ReviewSession["state"]["done"]; course?: string; path?: string; moves: boolean; onClose: () => void }) {
  const { t, locale } = useI18n()
  const { stats, due } = useVault()
  const [, navigate] = useLocation()
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    return () => void goes(el, { opacity: 0, transform: "scale(0.96)" }, 140)
  }, [])
  useLayoutEffect(() => {
    if (!moves) return
    const [circle, tick] = ref.current!.querySelectorAll("circle, path")
    rises([...ref.current!.children].slice(1), { delay: 200 })
    for (const [line, delay] of [[circle, 200], [tick, 520]] as const) play(line, { strokeDashoffset: 1 }, { strokeDashoffset: 0 }, 460, "ease-out", { delay })
    ref.current!.querySelector("button")!.focus({ preventScroll: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const ratings = new Map([...answers].reverse().map((a) => [a.key, a.rating]))
  const n = ratings.size
  const known = [...ratings.values()].filter((r) => r > 1).length
  const isPart = !!(course || path)
  const rest = isPart ? due : 0
  const tomorrow = isPart ? 0 : (stats?.forecast[1]?.count ?? 0)
  return (
    <div ref={ref} className="done">
      <svg viewBox="0 0 24 24" aria-hidden>
        <circle cx="12" cy="12" r="10" pathLength="1" />
        <path d="M7.5 12.5l3 3 6-6.5" pathLength="1" />
      </svg>
      <h1>{t(rest ? "done" : "allDone")}</h1>
      <p className="m">{n ? t("doneLine", { n, pct: percent(known / n, locale) }) : [t("allDoneText"), tomorrow && t("tomorrowDue", { n: tomorrow })].filter((x) => x).join(" ")}</p>
      <button className="btn big" onClick={onClose}>
        {t("close")}
      </button>
      {rest > 0 && (
        <button className="btn bare" onClick={() => navigate("/review", { replace: true })}>
          {t("learnRest", { n: rest })}
        </button>
      )}
    </div>
  )
}
