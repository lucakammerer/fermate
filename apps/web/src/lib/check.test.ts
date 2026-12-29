import type { DueCard } from "@fermate/core"
import { expect, it, vi } from "vitest"
import { type Answer, Answers } from "./answers"
import { ApiError } from "./api"
import { ReviewSession } from "./review"

class Shelf {
  map = new Map<string, string>()
  full = false
  get length() {
    return this.map.size
  }
  key = (i: number) => [...this.map.keys()][i] ?? null
  getItem = (k: string) => this.map.get(k) ?? null
  setItem = (k: string, v: string) => {
    if (this.full) throw new Error("QuotaExceededError")
    this.map.set(k, v)
  }
  removeItem = (k: string) => void this.map.delete(k)
}
const card = (key: string) => ({ key, reps: 0, path: "a.md", intervals: { 1: "2026-12-29T10:00:00Z", 2: "2026-12-29T10:00:00Z", 3: "2026-12-29T10:00:00Z", 4: "2026-12-29T10:00:00Z" } }) as unknown as DueCard
/** Counts like the server: every id once, and only if the card was not graded since. */
function server() {
  const log = new Map<string, { key: string; undone?: boolean }>()
  const reps = (key: string) => [...log.values()].filter((e) => e.key === key && !e.undone).length
  const grade = vi.fn(async ({ key, id, reps: shown }: { key: string; id: string; reps: number }) => {
    if (log.has(id)) return card(key)
    if (shown !== reps(key)) throw new ApiError(409, { error: "graded" })
    log.set(id, { key })
    return card(key)
  })
  const undo = vi.fn(async (id: string) => {
    const e = log.get(id)
    if (e) e.undone = true
    return { card: e ? card(e.key) : null }
  })
  const due = vi.fn(async () => ["a", "b", "c"].filter((k) => !reps(k)).map(card))
  return { grade, undo, due, counted: () => [...log.values()].filter((e) => !e.undone).map((e) => e.key) }
}
type Api = ConstructorParameters<typeof Answers>[0]
const answersOf = (api: unknown, id: string, shelf: Shelf, open: string[] = []) => new Answers(api as Api, shelf as unknown as Storage, { id, open: async () => new Set(open) })
const kept = (key: string): Answer => ({ id: `r-${key}`, key, reps: 0, rating: 3, from: 1, to: 2 })

it("CHECK 1 an answer that was undone while it was on its way does not count at the next visit", async () => {
  const s = server()
  const shelf = new Shelf()
  const hangs = { ...s, grade: () => new Promise<DueCard>(() => {}) }
  const session = new ReviewSession(hangs, answersOf(hangs, "one", shelf))
  await session.refresh()
  session.reveal()
  void session.grade(3)
  void session.undo()
  await new Promise((r) => setTimeout(r, 20))
  await answersOf(s, "two", shelf).restore()
  expect(s.counted()).toEqual([])
})

it("CHECK 2 one answer that the server always fails at does not hold back those of other pages", async () => {
  const s = server()
  const shelf = new Shelf()
  answersOf(s, "one", shelf).keep(kept("a"))
  answersOf(s, "two", shelf).keep(kept("b"))
  const grade = async (body: Parameters<typeof s.grade>[0]) => {
    if (body.key === "a") throw new ApiError(500, { error: "EACCES" })
    return s.grade(body)
  }
  for (let i = 0; i < 3; i++) await answersOf({ grade }, "three", shelf).restore()
  expect(s.counted()).toEqual(["b"])
})

it("CHECK 3 a broken entry does not hold back the others", async () => {
  const s = server()
  const shelf = new Shelf()
  shelf.setItem("fermate.answers.zero", "[{")
  answersOf(s, "one", shelf).keep(kept("a"))
  await answersOf(s, "two", shelf).restore().catch(() => {})
  expect(s.counted()).toEqual(["a"])
})

it("CHECK 4 without room an answer is only sent, and undone ones do not stay", async () => {
  const s = server()
  const shelf = new Shelf()
  const answers = answersOf(s, "one", shelf)
  shelf.full = true
  answers.keep(kept("a"))
  await answers.send(kept("a"))
  expect([s.counted(), shelf.length]).toEqual([["a"], 0])
})

it("CHECK 5 a login that has ended keeps the answer", async () => {
  const s = server()
  const shelf = new Shelf()
  answersOf(s, "one", shelf).keep(kept("a"))
  await answersOf({ grade: async () => Promise.reject(new ApiError(401, {})) }, "two", shelf).restore()
  expect(shelf.length).toBe(1)
  await answersOf(s, "two", shelf).restore()
  expect(s.counted()).toEqual(["a"])
})

it("CHECK 6 two new pages and two restores at once count it once", async () => {
  const s = server()
  const shelf = new Shelf()
  answersOf(s, "one", shelf).keep(kept("a"))
  const two = answersOf(s, "two", shelf)
  await Promise.all([two.restore(), two.restore(), answersOf(s, "three", shelf).restore()])
  expect([s.counted(), shelf.length]).toEqual([["a"], 0])
})

it("CHECK 7 an answer that is corrected before the first one is known to be taken back is the one that counts", async () => {
  const s = server()
  const shelf = new Shelf()
  const lossy = { ...s, grade: async (b: Parameters<typeof s.grade>[0]) => (await s.grade(b), Promise.reject(new TypeError("Failed to fetch"))) }
  const session = new ReviewSession(lossy, answersOf(lossy, "one", shelf))
  await session.refresh()
  session.reveal()
  await session.grade(3)
  const gone = { ...lossy, undo: () => new Promise<never>(() => {}) }
  Object.assign(lossy, gone)
  void session.grade(1)
  await new Promise((r) => setTimeout(r, 20))
  const ids = JSON.parse([...shelf.map.values()][0]) as Answer[]
  await answersOf(s, "two", shelf).restore()
  // Which rating counts now: the server has the first one, the shelf had the second one.
  expect({ onTheShelf: ids.map((a) => a.rating), counted: s.counted().length, sentLast: (await s.grade.mock.results.at(-1)!.value.then(() => "taken", (e: ApiError) => e.message)) as string }).toEqual({ onTheShelf: [1], counted: 1, sentLast: "taken" })
})
