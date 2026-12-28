import { type DueCard, dayKey, newId } from "@fermate/core"
import { ApiError, type api } from "./api"

type Api = Pick<typeof api, "due" | "grade" | "undo">

/** What one card was graded with, once. */
interface Answer {
  id: string
  key: string
  rating: number
  from: number
  to: number
}

export interface ReviewState {
  queue: DueCard[] | null
  revealed: boolean
  done: Answer[]
  /** The server did not say whether this one counts. */
  unsure?: Answer
  busy: boolean
  /** In the words of the server, or "offline". */
  error: string
}

/** How many cards are finished for today and how many come back. What is left of the total is the queue, the number that Today and the sidebar show. */
export function progress({ queue, done }: ReviewState): { done: number; total: number; back: number } {
  const seen = new Set(done.map((a) => a.key))
  const back = queue?.filter((c) => seen.has(c.key)).length ?? 0
  return { done: seen.size - back, total: seen.size + (queue?.length ?? 0) - back, back }
}

const DOUBLE_TAP = 400

/** One visit to the review page. A card that is shown and answered is one line in the log. */
export class ReviewSession {
  state: ReviewState = { queue: null, revealed: false, done: [], busy: false, error: "" }
  private listeners = new Set<() => void>()
  private chain = Promise.resolve()
  private loads = 0
  private shownAt = 0
  private revealedAt = 0

  constructor(
    private api: Api,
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
    if (!queue || load !== this.loads) return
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
    const { queue, revealed, busy } = this.state
    const card = queue?.[0]
    if (!card || !revealed || busy) return
    return this.run(async () => {
      let answer = this.state.unsure
      if (answer && answer.rating !== rating) {
        await this.takeBack(answer)
        answer = undefined
      }
      answer ??= { id: newId(), key: card.key, rating, from: this.shownAt, to: Date.now() }
      this.set({ unsure: answer })
      try {
        const { key } = await this.api.grade({ key: card.key, rating, ms: answer.to - answer.from, id: answer.id, reps: card.reps })
        // The first answer gives a new card its id, and it comes back with that.
        answer = { ...answer, key }
      } catch (e) {
        if (!(e instanceof ApiError) || e.status >= 500) throw e
        this.set({ unsure: undefined })
        this.show((await this.due()) ?? queue)
        throw e
      }
      this.set({ unsure: undefined, done: [...this.state.done, answer] })
      this.show((await this.due()) ?? queue.slice(1))
    })
  }

  undo = () => {
    const { busy, unsure, done } = this.state
    if (!busy && !unsure && !done.length) return
    return this.run(async () => {
      const { unsure, done } = this.state
      const answer = unsure ?? done.at(-1)
      if (!answer) return
      const { card } = await this.takeBack(answer)
      this.set({ unsure: undefined, done: done.filter((x) => x !== answer) })
      const queue = (await this.due()) ?? this.state.queue ?? []
      if (!card) return this.show(queue)
      this.shownAt = Date.now()
      this.set({ queue: [card, ...queue.filter((c) => c.key !== card.key)], revealed: true })
    })
  }

  private takeBack(answer: Answer) {
    // The reply can be lost here too. No grade may use this id again, the server would only say that it knows it.
    if (this.state.unsure) this.set({ unsure: { ...answer, rating: 0 } })
    return this.api.undo(answer.id)
  }

  private due() {
    return this.api.due(this.course, this.path).catch(() => undefined)
  }

  /** The card on the screen stays there unless it was graded. */
  private show(queue: DueCard[]) {
    const card = this.state.queue?.[0]
    const same = card && queue.find((c) => c.key === card.key && c.reps === card.reps)
    if (same) return this.set({ queue: [same, ...queue.filter((c) => c !== same)] })
    this.shownAt = Date.now()
    this.set({ queue, revealed: false })
  }

  private run(action: () => Promise<void>) {
    this.set({ busy: true })
    this.chain = this.chain.then(async () => {
      this.loads++
      this.set({ busy: true, error: "" })
      await action().catch((e: Error) => this.set({ error: e instanceof ApiError ? e.message : "offline" }))
      this.set({ busy: false })
    })
    return this.chain
  }

  private set(change: Partial<ReviewState>) {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }
}
