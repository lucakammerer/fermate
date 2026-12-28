import { type Course, type DueCard, apiUrl, dayBeforeExam } from "@fermate/core"
import { CircleHelp, Ellipsis, FileText, GraduationCap, Pencil, Undo2 } from "lucide-react"
import { type CSSProperties, type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react"
import { Link, useLocation, useSearchParams } from "wouter"
import { Bar } from "../components/Bar"
import { Empty } from "../components/Empty"
import { Cards } from "../components/icons"
import { useActions } from "../lib/actions"
import { api, known } from "../lib/api"
import { type MenuItem, openHelp, openMenu } from "../lib/dialog"
import { useVaultEvents } from "../lib/events"
import { type T, percent, useI18n } from "../lib/i18n"
import { usePhone } from "../lib/media"
import { nav } from "../lib/nav"
import { renderMarkdown } from "../lib/render"
import { ReviewSession, progress } from "../lib/review"
import { drafts } from "../lib/unsaved"
import { fileHref, notePath, titleOf, useVault } from "../lib/vault"
import "./review.css"

function interval(t: T, locale: string, iso: string): string {
  const minutes = Math.max(1, Math.round((new Date(iso).getTime() - Date.now()) / 60_000))
  const hours = Math.round(minutes / 60)
  const days = Math.round(hours / 24)
  const months = Math.round(days / 30.4)
  if (minutes < 60) return t("minutes", { n: minutes })
  if (hours < 24) return t("hours", { n: hours })
  if (days < 31) return t("days", { n: days })
  if (months < 12) return t("months", { n: months })
  const years = Math.round(days / 36.5) / 10
  return years === 1 ? t("years", { n: 1 }) : t("years", { n: years.toLocaleString(locale) })
}

const isCapped = (iso: string, course?: Course) => !!course?.examMode && !!course.exam && Math.abs(new Date(iso).getTime() - dayBeforeExam(course.exam).getTime()) < 60_000

/** Not if a window lies on top. */
const isOnTop = (page: HTMLElement) => {
  const main = page.closest("main")!
  const { left, top, width, height } = main.getBoundingClientRect()
  return main.contains(document.elementFromPoint(left + width / 2, top + height / 2))
}

/** Lists, tables and long texts are smaller than a question and start on the left. */
const isLong = (md: string) => md.length > 180 || /\n|^\s*(?:[-*+|>]|\d+\.)\s|```/.test(md)

/** The last visit. Going back to it, as after a look into the note, goes on where it was. */
let last: { of: string; session: ReviewSession } | undefined

export function Review() {
  const { t, locale } = useI18n()
  const { courses, files, offline, refresh } = useVault()
  const [, navigate] = useLocation()
  const [params] = useSearchParams()
  const course = params.get("course") ?? undefined
  const path = params.get("path") ?? undefined
  const of = JSON.stringify([course, path])
  const session = useMemo(() => (last?.of === of && nav.state.came === "history" ? last.session : new ReviewSession(api, course, path, known<DueCard[]>(apiUrl("/api/due", { course, path })))), [of, course, path])
  const state = useSyncExternalStore(session.subscribe, () => session.state)
  const { queue, revealed, done: answers, unsure, busy, error } = state
  const { grade, undo, reveal } = session
  const page = useRef<HTMLDivElement>(null)
  const card = queue?.[0]
  const phone = usePhone()

  useEffect(() => {
    last = { of, session }
    // What was just typed can still be on its way, and it can change the cards.
    void drafts.saveAll().then(session.refresh)
  }, [of, session])
  useVaultEvents((e) => {
    if (e.type === "reviews") void session.refresh()
  })

  const edit = useCallback(() => {
    if (card) navigate(`${notePath(card.path)}?line=${card.line}`)
  }, [navigate, card])

  /** Back to where it was started. */
  const stop = useCallback(() => (nav.state.at ? history.back() : navigate("/", { replace: true })), [navigate])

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
  const undoable = answers.length > 0 || !!unsure
  const scopes: MenuItem[] = [
    ...(course || path ? [{ label: t("reviewAll"), icon: Cards, run: () => navigate("/review") }] : []),
    ...courses.filter((c) => c.id !== course && c.id).map((c) => ({ label: t("reviewOnly", { name: c.title }), icon: GraduationCap, run: () => navigate(`/review?course=${encodeURIComponent(c.id)}`) })),
  ]
  const top = (
    <header data-fade>
      <Bar title={t("review")} />
      <button className="btn alt" onClick={stop}>
        {t("stopReview")}
      </button>
      {/* One that comes back is on its half way. */}
      <div className="bar" role="progressbar" aria-label={t("review")} aria-valuenow={done} aria-valuemax={total}>
        <i style={{ "--part": total ? (done + back / 2) / total : 0 } as CSSProperties} />
      </div>
      <span className="m">{queue && [t("progress", { done, total }), back && t("cardsBack", { n: back })].filter((x) => x).join(", ")}</span>
      {undoable && (
        <button className="btn bare" title="U" aria-label={t("undo")} onClick={() => void undo()}>
          <Undo2 className="icon" />
        </button>
      )}
      {card && (
        <button className="btn bare" aria-label={t("more")} aria-haspopup="menu" onClick={(e) => openMenu(e, [{ label: t("editCard"), icon: Pencil, run: edit }, !phone && { label: t("shortcuts"), icon: CircleHelp, run: openHelp }, scopes.length > 0 && "line", ...scopes])}>
          <Ellipsis className="icon" />
        </button>
      )}
    </header>
  )
  const alert = error && (
    <p className="warn" role="alert">
      <span>{error === "graded" ? t("gradedElsewhere") : error === "offline" ? t("answerLost") : /not found/i.test(error) ? t("cardGone") : error}</span>
    </p>
  )

  if (queue ? !card : offline)
    return (
      <div ref={page} className="study">
        {top}
        {alert}
        {queue ? (
          <End answers={answers} course={course} path={path} />
        ) : (
          <Empty title={t("offlineTitle")} text={t("noAnswer")}>
            <button className="btn" onClick={() => (refresh(), void session.refresh())}>
              {t("retry")}
            </button>
          </Empty>
        )}
      </div>
    )

  const mine = courses.find((c) => c.id === card?.course)
  const where = card && ([mine?.title, ...card.context.split(" › ")].filter((x) => x).join(", ") || titleOf(files, card.path))
  const behind = Math.min(2, (queue?.length ?? 0) - 1)

  return (
    <div ref={page} className="study">
      {top}
      <div className="desk-top">
        <div className="pile">
          {behind > 1 && <div className="under two" data-fade />}
          {behind > 0 && <div className="under" data-fade />}
          <article className="sheet" data-card onClick={onCard}>
            {card && (
              <>
                <p className="m fine">{where}</p>
                <div className="text">
                  <h1 className={`card-body${isLong(card.front) ? " long" : card.front.length > 80 ? " mid" : ""}`} dangerouslySetInnerHTML={{ __html: renderMarkdown(card.front) }} />
                  {revealed && <div className={`ans card-body${isLong(card.back) ? " long" : ""}`} dangerouslySetInnerHTML={{ __html: renderMarkdown(card.back) }} />}
                </div>
              </>
            )}
          </article>
        </div>
      </div>
      <div className="act" data-fade>
        {alert}
        {!card || !revealed ? (
          <button className="btn big wide" title={t("space")} onClick={reveal}>
            {t("showAnswer")}
          </button>
        ) : (
          <div className="rate">
            {([1, 2, 3, 4] as const).map((r) => (
              <button key={r} title={[r, isCapped(card.intervals[r], mine) && t("beforeExam")].filter((x) => x).join(": ")} disabled={busy} onClick={(e) => void (e.detail ? session.tap(r) : grade(r))}>
                {t(({ 1: "again", 2: "hard", 3: "good", 4: "easy" } as const)[r])}
                <span>{interval(t, locale, card.intervals[r])}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** Nothing is left to study: what was done, and the one thing that comes next. */
function End({ answers, course, path }: { answers: ReviewSession["state"]["done"]; course?: string; path?: string }) {
  const { t, locale } = useI18n()
  const { stats, due, files } = useVault()
  const actions = useActions()
  if (!stats) return null
  const first = new Map([...answers].reverse().map((a) => [a.key, a]))
  const n = first.size
  const known = [...first.values()].filter((a) => a.rating > 1).length
  const minutes = n && Math.max(1, Math.round((answers.at(-1)!.to - answers[0].from) / 60_000))
  const tomorrow = stats.forecast[1]?.count ?? 0

  if (!n && !stats.total)
    return (
      <Empty title={t("noCardsYet")} text={t("noCardsYetText")}>
        <button className="btn" onClick={() => void actions.newNote()}>
          {t("newNote")}
        </button>
      </Empty>
    )
  const go = (href: string, label: string, icon?: ReactNode) => (
    <Link href={href} className="btn">
      {icon}
      {label}
    </Link>
  )
  return (
    <Empty
      title={course || path ? (n ? t("done") : t("allDoneText")) : t("allDone")}
      text={n ? t("doneLine", { n, min: minutes, pct: percent(known / n, locale) }) : tomorrow ? t("tomorrowDue", { n: tomorrow }) : course || path ? undefined : t("allDoneText")}
    >
      {path ? go(notePath(path), t("backTo", { name: titleOf(files, path) }), <FileText className="icon" />) : course && due ? go("/review", t("learnRest", { n: due })) : go("/", t("toToday"))}
    </Empty>
  )
}
