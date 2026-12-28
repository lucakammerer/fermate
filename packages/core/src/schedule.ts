import { type Card as FsrsCard, type FSRS, type Grade, Rating, State, createEmptyCard, fsrs } from "ts-fsrs"
import { isDay } from "./course"

export { Rating, State }
export type { FsrsCard }

export type Grade4 = 1 | 2 | 3 | 4

export interface Review {
  id: string
  key: string
  rating: Grade4
  ts: string
  ms?: number
  src?: string
}

export interface Undo {
  id: string
  undo: string
  ts: string
}

export type LogEntry = Review | Undo

export interface ScheduleOpts {
  retention: number
  /** When the day before the exam starts, if the course is in exam mode. */
  lastDay?: Date
}

export interface ReviewRecord {
  id: string
  ts: number
  rating: Grade4
  before: State
}

export interface CardState {
  card: FsrsCard
  history: ReviewRecord[]
}

const DAY = 86_400_000
const schedulers = new Map<number, FSRS>()

export function scheduler(retention: number): FSRS {
  let f = schedulers.get(retention)
  if (!f) {
    f = fsrs({ request_retention: retention, enable_fuzz: true })
    schedulers.set(retention, f)
  }
  return f
}

export function isUndo(e: LogEntry): e is Undo {
  return "undo" in e
}

const TIME = /^T(?!24)\d\d:\d\d:\d\d(\.\d{1,9})?(Z|[+-]\d\d:\d\d)$/

function isEntry(e: unknown): e is LogEntry {
  if (typeof e !== "object" || !e) return false
  const { id, undo, key, rating, ts } = e as Record<string, unknown>
  if (undo !== undefined) return typeof undo === "string"
  if (typeof id !== "string" || typeof key !== "string" || ![1, 2, 3, 4].includes(rating as number) || typeof ts !== "string") return false
  // Programs that know no time write the year 1 or 9999.
  if (ts < "1970" || ts >= "9999") return false
  return isDay(ts.slice(0, 10)) && TIME.test(ts.slice(10)) && !Number.isNaN(Date.parse(ts))
}

/** Where a vault keeps its index and the review log. Fermate was called Gyrus before, and vaults from then stay as they are. */
export const DATA_DIRS = [".fermate", ".gyrus"] as const

export const dataDir = (exists: (dir: string) => boolean) => (!exists(DATA_DIRS[0]) && exists(DATA_DIRS[1]) ? DATA_DIRS[1] : DATA_DIRS[0])

export const REVIEW_LOG = "reviews.jsonl"

/** The log or a copy that a folder sync left next to it. Each tool has other names for them. */
export const isReviewLog = (path: string) => /^\.(fermate|gyrus)\/reviews[^/]*\.jsonl$/.test(path)

/** To be read before the log, so that undo takes back the last review of the log. */
export const conflictCopies = (paths: string[]) => paths.filter((p) => isReviewLog(p) && !p.endsWith(`/${REVIEW_LOG}`)).sort()

/**
 * Every review once, as conflict copies share most of their lines with the log.
 * Skips every line that is not an entry, for example half a line after a crash.
 */
export function parseLog(...logs: string[]): LogEntry[] {
  const lines = logs.flatMap((log) => log.split("\n"))
  const entries = lines.flatMap((line) => {
    try {
      const e: unknown = JSON.parse(line.replace(/^\uFEFF/, ""))
      return isEntry(e) ? [e] : []
    } catch {
      return []
    }
  })
  const seen = new Set<string>()
  return entries.filter((e) => isUndo(e) || (!seen.has(e.id) && seen.add(e.id)))
}

export function examClamp(due: Date, now: Date, opts: ScheduleOpts): Date {
  const last = opts.lastDay
  // Any later, the last review would come back forever.
  if (!last || now.getTime() >= last.getTime() - DAY / 2) return due
  return due > last ? last : due
}

/** Never before the previous review, which may come from a device whose clock is ahead. */
export function reviewTime(prev: FsrsCard | undefined, now: Date): Date {
  return prev?.last_review && prev.last_review > now ? prev.last_review : now
}

export function nextCard(prev: FsrsCard | undefined, rating: Grade4, now: Date, opts: ScheduleOpts): FsrsCard {
  const at = reviewTime(prev, now)
  const f = scheduler(opts.retention)
  const card = f.next(prev ?? createEmptyCard(at), at, rating as Grade).card
  return { ...card, due: examClamp(card.due, at, opts) }
}

export function preview(prev: FsrsCard | undefined, at: Date, opts: ScheduleOpts): Record<Grade4, Date> {
  const out = {} as Record<Grade4, Date>
  for (const r of [1, 2, 3, 4] as Grade4[]) out[r] = nextCard(prev, r, at, opts).due
  return out
}

export function undoneIds(entries: readonly LogEntry[]): Set<string> {
  const s = new Set<string>()
  for (const e of entries) if (isUndo(e)) s.add(e.undo)
  return s
}

/** The review that undo takes back. */
export function lastReview(entries: readonly LogEntry[]): Review | undefined {
  const undone = undoneIds(entries)
  return entries.findLast((e): e is Review => !isUndo(e) && !undone.has(e.id))
}

export function replay(entries: LogEntry[], optsFor: (key: string) => ScheduleOpts): Map<string, CardState> {
  const undone = undoneIds(entries)
  const states = new Map<string, CardState>()
  const reviews = entries.filter((e): e is Review => !isUndo(e) && !undone.has(e.id))
  reviews.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))
  for (const r of reviews) applyReview(states, r, optsFor(r.key))
  return states
}

export function applyReview(states: Map<string, CardState>, r: Review, opts: ScheduleOpts): CardState {
  const at = new Date(r.ts)
  const prev = states.get(r.key)
  const before = prev?.card.state ?? State.New
  const next: CardState = {
    card: nextCard(prev?.card, r.rating, at, opts),
    history: [...(prev?.history ?? []), { id: r.id, ts: at.getTime(), rating: r.rating, before }],
  }
  states.set(r.key, next)
  return next
}

export function retrievability(card: FsrsCard | undefined, at: Date): number {
  if (!card || card.state === State.New) return 0
  return scheduler(0.9).get_retrievability(card, at, false)
}

export function newId(prefix = "r"): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}
