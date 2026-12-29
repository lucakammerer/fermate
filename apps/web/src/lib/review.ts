import { type DueCard, type Grade4, dayKey, newId } from "@fermate/core"
import { type Answer, type Answers, isRefused } from "./answers"
import { ApiError, type api } from "./api"

type Api = Pick<typeof api, "due" | "undo">

/** An answer whose card has left the screen before the server has said that it counts. */
interface Pending {
  card: DueCard
  answer: Answer
}

/** How the card on the screen changed the last time. A side is -1 or 1, and 0 without one. */
interface Turn {
  /** Which card of the visit it is. */
  n: number
  out: number
  in: number
}

export interface ReviewState {
  queue: DueCard[] | null
  revealed: boolean
  done: Answer[]
  pending: Pending[]
  /** The server did not say whether this one counts. */
  unsure?: Answer
  busy: boolean
  /** In the words of the server, or "offline". */
  error: string
  turn: Turn
}

/** How many cards are finished for today and how many come back. What is left of the total is the queue, the number that Today and the sidebar show. */
export function progress({ queue, done, pending }: ReviewState): { done: number; total: number; back: number } {
  const seen = new Set(done.map((a) => a.key))
  const again = queue?.filter((c) => seen.has(c.key)).length ?? 0
  const soon = pending.filter(({ card, answer }) => dayKey(new Date(card.intervals[answer.rating as Grade4])) === dayKey(answer.to)).length
  const back = again + soon
  return { done: seen.size - back, total: seen.size + (queue?.length ?? 0) - again, back }
}

/** A forgotten card leaves to the left, one that was known to the right. */
const sideOf = (rating: number) => (rating > 2 ? 1 : -1)

const DOUBLE_TAP = 400

/**
 * One visit to the review page. A card that is shown and answered is one line in the log. The next card is there at once,
 * and the answers go to the server one after the other. One that does not get there brings its card back.
 */
export class ReviewSession {
  state: ReviewState = { queue: null, revealed: false, done: [], pending: [], busy: false, error: "", turn: { n: 0, out: 0, in: 0 } }
  private listeners = new Set<() => void>()
  private chain = Promise.resolve()
  private loads = 0
  private shownAt = 0
  private revealedAt = 0
  /** The ids of the answers that are being taken back. */
  private undone = new Set<string>()

  constructor(
    private api: Api,
    private answers: Answers,
    private course?: string,
    private path?: string,
    /** The cards that are known already. The page shows the first one at once. */
    queue: DueCard[] | null = null,
  ) {
    this.state = { ...this.state, queue }
    this.shownAt = Date.now()
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  /** Loads the queue, also after reviews in other windows and programs. */
  refresh = async () => {
    // What is under way loads it at its end.
    if (this.state.busy || this.state.unsure) return
    const load = ++this.loads
    const queue = await this.due()
    if (load !== this.loads) return
    if (!queue) return this.state.queue ?? this.set({ error: "offline" })
    if (!this.state.queue) this.set({ error: "" })
    const last = this.state.done.at(-1)
    if (last && dayKey(last.to) !== dayKey(Date.now())) this.set({ done: [] })
    this.show(queue)
  }

  reveal = () => {
    if (this.state.revealed || !this.state.queue?.length) return
    this.revealedAt = Date.now()
    this.set({ revealed: true })
  }

  /** With the mouse or a finger: the second tap on "Show answer" lands on a grade. */
  tap = (rating: number) => {
    if (Date.now() - this.revealedAt > DOUBLE_TAP) return this.grade(rating)
  }

  grade = (rating: number) => {
    const { queue, revealed, unsure, done, pending } = this.state
    const card = queue?.[0]
    if (!card || !revealed) return
    const answer = unsure?.rating === rating ? unsure : { id: newId(), key: card.key, reps: card.reps, rating, from: this.shownAt, to: Date.now() }
    const own = { card, answer }
    if (unsure && unsure !== answer) this.answers.keep({ ...unsure, rating: 0 })
    this.answers.keep(answer)
    this.set({ unsure: undefined, error: "", done: [...done, answer], pending: [...pending, own] })
    this.put(queue.slice(1), false, sideOf(rating))
    return this.run(async () => {
      // The one before it is back on the screen, and this one behind it.
      if (!this.state.pending.includes(own)) return
      let doubt = unsure && { ...unsure, rating: 0 }
      try {
        if (unsure && unsure !== answer) await this.answers.takeBack(unsure)
        doubt = answer
        const { key } = await this.answers.send(answer)
        // The first answer gives a new card its id, and it comes back with that.
        this.set({ done: this.state.done.map((a) => (a === answer ? { ...a, key } : a)) })
      } catch (e) {
        const { pending, done, queue } = this.state
        // This card is gone or graded elsewhere. What comes after it still counts.
        const lost = isRefused(e) ? [own] : pending
        this.set({ pending: pending.filter((p) => !lost.includes(p)), done: done.filter((a) => !lost.some((p) => p.answer === a)) })
        if (!isRefused(e)) {
          this.set({ unsure: doubt })
          this.put([...lost.map((p) => p.card), ...(queue ?? [])], true, 0, sideOf(rating))
          throw e
        }
        await this.load()
        throw e
      }
      this.set({ pending: this.state.pending.filter((p) => p !== own) })
      await this.load()
    })
  }

  undo = () => {
    const { unsure, done } = this.state
    const answer = [...done, ...(unsure ? [unsure] : [])].findLast((a) => !this.undone.has(a.id))
    if (!answer) return
    const { id } = answer
    this.undone.add(id)
    // Its turn may come too late. Then the next page takes it back.
    this.answers.keep({ ...answer, rating: 0 })
    this.set({ error: "" })
    return this.run(async () => {
      try {
        const { unsure, done } = this.state
        // The server refused it, or one before it got lost. Its card is back or gone already.
        if (unsure ? unsure.id !== id : !done.some((a) => a.id === id)) return
        // The reply can be lost here too. No grade may use this id again, the server would only say that it knows it.
        if (unsure) this.set({ unsure: { ...unsure, rating: 0 } })
        const { card } = await this.answers.takeBack(answer)
        this.set({ unsure: undefined, error: "", done: this.state.done.filter((a) => a.id !== id) })
        const queue = (await this.due()) ?? this.state.queue ?? []
        if (!card) return this.show(queue)
        this.put([card, ...queue.filter((c) => c.key !== card.key)], true, 0, sideOf(answer.rating))
      } finally {
        this.undone.delete(id)
      }
    })
  }

  /** For a page that is closed or hidden: nobody may be left to send what waits in line. The server counts each answer once. */
  keep = () => {
    for (const { answer } of this.state.pending) if (!this.undone.has(answer.id)) this.answers.send(answer).catch(() => {})
    // Each can get there before its answer, so the next page does it once more.
    for (const id of this.undone) this.api.undo(id).catch(() => {})
  }

  /** When all that was answered is on the server, or will not get there. */
  settled = () => this.chain

  private due() {
    return this.api.due(this.course, this.path).catch(() => undefined)
  }

  private async load() {
    const queue = await this.due()
    if (queue) this.show(queue)
  }

  /** The card on the screen stays there unless it was graded. */
  private show(all: DueCard[]) {
    const isSame = (a: DueCard) => (b: DueCard) => a.key === b.key && a.reps === b.reps
    const queue = all.filter((c) => !this.state.pending.some((p) => isSame(c)(p.card)))
    const card = this.state.queue?.[0]
    const same = card && queue.find(isSame(card))
    if (same) this.set({ queue: [same, ...queue.filter((c) => c !== same)] })
    else this.put(queue, false)
  }

  /** Brings the first of these cards to the screen. */
  private put(queue: DueCard[], revealed: boolean, out = 0, into = 0) {
    const { queue: before, turn } = this.state
    this.shownAt = Date.now()
    this.set({ queue, revealed, turn: before && before[0]?.key !== queue[0]?.key ? { n: turn.n + 1, out, in: into } : turn })
  }

  private run(action: () => Promise<void>) {
    this.loads++
    this.set({ busy: true })
    const mine: Promise<void> = this.chain.then(async () => {
      await action().catch((e: Error) => this.set({ error: e instanceof ApiError ? e.message : "offline" }))
      // What is typed since then waits in line.
      if (this.chain === mine) this.set({ busy: false })
    })
    return (this.chain = mine)
  }

  private set(change: Partial<ReviewState>) {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }
}
