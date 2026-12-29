import type { DueCard } from "@fermate/core"
import { ApiError, type api } from "./api"
import { base } from "./base"
import type { Pages } from "./pages"

type Api = Pick<typeof api, "grade" | "undo">

/** Several demos can lie at one address. */
const PREFIX = `fermate.answers.${base}.`

/** What one card was graded with, once. */
export interface Answer {
  id: string
  key: string
  /** How many reviews the card had when it was shown. */
  reps: number
  /** 0 once it was taken back. */
  rating: number
  from: number
  to: number
}

/** A proxy that cannot reach the server gives no reason, and too many requests at once are no such case. */
const isAnswered = (e: unknown): e is ApiError => e instanceof ApiError && !!e.body.error && e.status !== 429
/** The server said no, and would say it again. */
export const isRefused = (e: unknown) => isAnswered(e) && e.status < 500

/** What a page has kept, without what is broken. */
function read(text: string | null): Answer[] {
  try {
    return (JSON.parse(text ?? "") as (Answer | null)[]).filter((a): a is Answer => !!a?.id && !!a.key)
  } catch {
    return []
  }
}

/**
 * Keeps every answer in the browser until the server has it, and the next page sends it again. When the whole browser is
 * closed, what a slow server has not taken yet is lost. The server counts each one once.
 */
export class Answers {
  /** The last one for each card, and all that were taken back, by their ids. */
  private readonly own = new Map<string, Answer>()

  constructor(
    private readonly api: Api,
    private readonly storage: Storage,
    private readonly pages: Pick<Pages, "id" | "open">,
  ) {}

  keep(answer: Answer): void {
    for (const { id, key, rating } of this.own.values()) if (rating && key === answer.key) this.own.delete(id)
    this.own.set(answer.id, answer)
    this.store()
  }

  /** Not one that was taken back since. */
  forget({ id, rating }: Answer): void {
    if (this.own.get(id)?.rating !== rating) return
    this.own.delete(id)
    this.store()
  }

  async send(answer: Answer): Promise<DueCard> {
    const { key, rating, from, to, id, reps } = answer
    try {
      const card = await this.api.grade({ key, rating, ms: to - from, id, reps, ago: Date.now() - to })
      this.forget(answer)
      return card
    } catch (e) {
      if (isRefused(e)) this.forget(answer)
      throw e
    }
  }

  async takeBack(answer: Answer): Promise<{ card: DueCard | null }> {
    const r = await this.api.undo(answer.id)
    this.forget({ ...answer, rating: 0 })
    return r
  }

  /** Sends the answers of pages that are gone. One that is still open sends its own. */
  async restore(): Promise<void> {
    const kept = () => Array.from({ length: this.storage.length }, (_, i) => this.storage.key(i)!).filter((key) => key.startsWith(PREFIX) && key !== PREFIX + this.pages.id)
    if (!kept().length) return
    const open = await this.pages.open()
    for (const place of kept()) {
      if (open.has(place.slice(PREFIX.length))) continue
      const left: Answer[] = []
      for (const answer of read(this.storage.getItem(place))) {
        try {
          // The server would refuse a later one of the same card.
          if (left.some(({ key }) => key === answer.key)) left.push(answer)
          else await (answer.rating ? this.send(answer) : this.takeBack(answer))
        } catch (e) {
          // All of them wait for the next connection.
          if (!isAnswered(e)) return
          if (!isRefused(e)) left.push(answer)
        }
      }
      if (left.length) this.storage.setItem(place, JSON.stringify(left))
      else this.storage.removeItem(place)
    }
  }

  private store(): void {
    const place = PREFIX + this.pages.id
    try {
      if (this.own.size) this.storage.setItem(place, JSON.stringify([...this.own.values()]))
      else this.storage.removeItem(place)
    } catch {
      // Without room they are only sent.
    }
  }
}
