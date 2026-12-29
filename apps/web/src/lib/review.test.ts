import { type DueCard, type LogEntry, type Review, isUndo, undoneIds } from "@fermate/core"
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest"
import { Answers } from "./answers"
import { ApiError } from "./api"
import { ReviewSession, progress } from "./review"

/** A server with three cards. A graded card is not due again. */
function server() {
  const log: LogEntry[] = []
  const counting = () => {
    const undone = undoneIds(log)
    return log.filter((e): e is Review => !isUndo(e) && !undone.has(e.id))
  }
  const card = (key: string) => ({ key, reps: counting().filter((r) => r.key === key).length, intervals: {} }) as DueCard
  const api = {
    due: async () => ["a", "b", "c"].map(card).filter((c) => !c.reps),
    grade: async ({ key, rating, id, reps }: { key: string; rating: number; id: string; reps: number }) => {
      if (log.some((e) => e.id === id)) return card(key)
      if (card(key).reps !== reps) throw new ApiError(409, { error: "graded" })
      log.push({ id, key, rating, ts: new Date().toISOString() } as Review)
      return card(key)
    },
    undo: async (id: string) => {
      const review = log.find((e): e is Review => !isUndo(e) && e.id === id)
      if (review && !undoneIds(log).has(id)) log.push({ id: `u${id}`, undo: id, ts: "" })
      return { card: review ? card(review.key) : null }
    },
  }
  const graded = () => counting().map((r) => [r.key, r.rating])
  return { api, log, graded }
}

type Api = ReturnType<typeof server>["api"]

/** What a browser keeps. */
class Shelf {
  map = new Map<string, string>()
  get length() {
    return this.map.size
  }
  key = (i: number) => [...this.map.keys()][i] ?? null
  getItem = (k: string) => this.map.get(k) ?? null
  setItem = (k: string, v: string) => void this.map.set(k, v)
  removeItem = (k: string) => void this.map.delete(k)
}
const answersOf = (api: Api, page = "page", shelf = new Shelf(), others: string[] = []) => new Answers(api, shelf as unknown as Storage, { id: page, open: async () => new Set(others) })
const visit = (api: Api, answers = answersOf(api)) => new ReviewSession(api, answers)

async function open(api: Api, answers?: Answers) {
  const session = visit(api, answers)
  await session.refresh()
  return session
}
const answer = async (session: ReviewSession, rating: number) => {
  session.reveal()
  await session.grade(rating)
}
const shown = (session: ReviewSession) => session.state.queue?.[0]?.key

/** The server does it, but its reply never arrives. */
function loseNext(api: ReturnType<typeof server>["api"], method: "grade" | "undo") {
  const real = api[method] as (sent: unknown) => Promise<unknown>
  const lost = async (sent: unknown) => {
    Object.assign(api, { [method]: real })
    await real(sent)
    throw new TypeError("Failed to fetch")
  }
  Object.assign(api, { [method]: lost })
}

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }))
afterEach(() => void vi.useRealTimers())

it("ignores a second press while the first is on its way", async () => {
  const { api, graded } = server()
  const session = await open(api)
  session.reveal()
  const first = session.grade(3)
  await Promise.all([first, session.grade(3)])
  await session.grade(3)
  expect(graded()).toEqual([["a", 3]])
  expect([shown(session), session.state.revealed, session.state.error]).toEqual(["b", false, ""])
})

it("counts an answer once when the reply of the server was lost", async () => {
  const { api, log, graded } = server()
  const session = await open(api)
  loseNext(api, "grade")
  await answer(session, 3)
  expect([shown(session), session.state.error]).toEqual(["a", "offline"])
  // The event of the review can arrive although the reply did not.
  await session.refresh()
  await session.grade(3)
  expect(log).toHaveLength(1)
  expect([shown(session), session.state.done.length, session.state.error]).toEqual(["b", 1, ""])

  loseNext(api, "grade")
  await answer(session, 3)
  await session.grade(1)
  expect(graded()).toEqual([["a", 3], ["b", 1]])

  loseNext(api, "grade")
  await answer(session, 4)
  await session.undo()
  expect(graded()).toEqual([["a", 3], ["b", 1]])
  expect([shown(session), session.state.revealed, session.state.done.length]).toEqual(["c", true, 2])
})

it("shows the next card at once, and brings back all that was graded after an answer that got lost", async () => {
  const { api, log, graded } = server()
  const session = await open(api)
  session.reveal()
  void session.grade(4)
  expect([shown(session), session.state.revealed, progress(session.state).done]).toEqual(["b", false, 1])
  await session.settled()
  loseNext(api, "grade")
  session.reveal()
  void session.grade(2)
  await answer(session, 1)
  expect(session.state.queue!.map((c) => c.key)).toEqual(["b", "c"])
  expect([session.state.revealed, session.state.error, session.state.done.length]).toEqual([true, "offline", 1])
  await session.grade(2)
  await answer(session, 3)
  expect(graded()).toEqual([["a", 4], ["b", 2], ["c", 3]])
  expect(log.filter((e) => "rating" in e && e.key === "c")).toHaveLength(1)
})

it.each(["undo", "another grade"])("counts the next grade when the replies to a grade and to %s were lost", async (way) => {
  const { api, graded } = server()
  const session = await open(api)
  loseNext(api, "grade")
  await answer(session, 3)
  loseNext(api, "undo")
  await (way === "undo" ? session.undo() : session.grade(1))
  await session.grade(3)
  expect(graded()).toEqual([["a", 3]])
  expect([shown(session), session.state.done.length, session.state.error]).toEqual(["b", 1, ""])
})

it("goes on with the next card when the queue cannot be loaded", async () => {
  const { api, graded } = server()
  const session = await open(api)
  vi.spyOn(api, "due").mockRejectedValueOnce(new TypeError("Failed to fetch"))
  await answer(session, 3)
  await answer(session, 2)
  expect(graded()).toEqual([["a", 3], ["b", 2]])
})

it("says so when it starts without a connection, and goes on when there is one", async () => {
  const { api } = server()
  const session = visit({ ...api, due: vi.fn(api.due).mockRejectedValueOnce(new TypeError("Failed to fetch")) })
  await session.refresh()
  expect(session.state).toMatchObject({ queue: null, error: "offline" })
  await session.refresh()
  expect(session.state).toMatchObject({ queue: [{ key: "a" }, { key: "b" }, { key: "c" }], error: "" })
})

it("drops a card that another window graded", async () => {
  const { api, graded } = server()
  const [session, other] = [await open(api), await open(api)]
  other.reveal()
  await answer(session, 3)
  await other.refresh()
  expect([shown(other), other.state.revealed]).toEqual(["b", false])

  // This window hears nothing of the next one.
  other.reveal()
  await answer(session, 4)
  await other.grade(1)
  expect(graded()).toEqual([["a", 3], ["b", 4]])
  expect([shown(other), other.state.revealed, other.state.error, other.state.done]).toEqual(["c", false, "graded", []])
})

it("hides the answer again when another window graded the card and it is due again", async () => {
  const { api } = server()
  const session = await open(api)
  session.reveal()
  vi.spyOn(api, "due").mockResolvedValueOnce([{ key: "a", reps: 1 }] as DueCard[])
  await session.refresh()
  expect([shown(session), session.state.revealed]).toEqual(["a", false])
})

it("keeps the card on the screen when the queue changes around it", async () => {
  const { api, graded } = server()
  const session = await open(api)
  session.reveal()
  vi.spyOn(api, "due").mockResolvedValueOnce([{ key: "z", reps: 0 }, { key: "a", reps: 0 }] as DueCard[])
  await session.refresh()
  expect([shown(session), session.state.revealed]).toEqual(["a", true])
  await session.grade(3)
  expect(graded()).toEqual([["a", 3]])
})

it("undoes only the reviews of this visit, each once", async () => {
  const { api, log, graded } = server()
  await answer(await open(api), 3)
  const session = await open(api)
  await session.undo()
  expect(log).toHaveLength(1)

  await answer(session, 2)
  await answer(await open(api), 4)
  loseNext(api, "undo")
  await session.undo()
  await session.undo()
  await session.undo()
  expect(graded()).toEqual([["a", 3], ["c", 4]])
  expect(log).toHaveLength(4)
  expect([shown(session), session.state.revealed]).toEqual(["b", true])
})

it("loads the queue although undo is pressed before it is there", async () => {
  const session = visit(server().api)
  await Promise.all([session.refresh(), session.undo()])
  expect(shown(session)).toBe("a")
})

it("undoes a review that is still on its way", async () => {
  const { api, graded } = server()
  const session = await open(api)
  session.reveal()
  await Promise.all([session.grade(3), session.undo()])
  expect(graded()).toEqual([])
  expect([shown(session), session.state.revealed]).toEqual(["a", true])
})

it("does not grade with the second tap on the button that shows the answer", async () => {
  const { api, log } = server()
  const session = await open(api)
  session.reveal()
  vi.advanceTimersByTime(120)
  await session.tap(1)
  expect(log).toEqual([])
  vi.advanceTimersByTime(1000)
  await session.tap(1)
  expect(log).toHaveLength(1)
})

it("counts a card when it is finished, and the rest is what the queue still has", async () => {
  const { api } = server()
  const session = await open(api)
  expect(progress(session.state)).toEqual({ done: 0, total: 3, back: 0 })
  // Forgotten, so it is due again at the end. The first answer also gave it an id.
  vi.spyOn(api, "grade").mockResolvedValueOnce({ key: "^g-a", reps: 1 } as DueCard)
  const due = vi.spyOn(api, "due").mockResolvedValueOnce([{ key: "b", reps: 0 }, { key: "c", reps: 0 }, { key: "^g-a", reps: 1 }] as DueCard[])
  await answer(session, 1)
  expect(progress(session.state)).toEqual({ done: 0, total: 3, back: 1 })
  due.mockResolvedValueOnce([{ key: "c", reps: 0 }, { key: "^g-a", reps: 1 }] as DueCard[])
  await answer(session, 3)
  expect(progress(session.state)).toEqual({ done: 1, total: 3, back: 1 })
  due.mockResolvedValue([])
  await answer(session, 3)
  expect(progress(session.state)).toEqual({ done: 3, total: 3, back: 0 })
})

it("starts to count again on another day", async () => {
  vi.setSystemTime(new Date(2026, 11, 28, 12))
  const { api } = server()
  const session = await open(api)
  await answer(session, 3)
  await session.refresh()
  expect(progress(session.state).done).toBe(1)
  vi.setSystemTime(new Date(2026, 11, 29, 12))
  await session.refresh()
  expect(progress(session.state)).toEqual({ done: 0, total: 2, back: 0 })
})

it("sends what waits in line when the page is closed, and each answer counts once", async () => {
  const { api, graded } = server()
  const session = await open(api)
  const real = api.grade
  // The first answer hangs for as long as the page is there.
  let go = () => {}
  api.grade = async (sent) => {
    api.grade = real
    await new Promise<void>((r) => (go = r))
    return real(sent)
  }
  for (const rating of [3, 1, 4]) void answer(session, rating)
  await new Promise((r) => setTimeout(r, 0))
  session.keep()
  await new Promise((r) => setTimeout(r, 0))
  expect(graded()).toEqual([["a", 3], ["b", 1], ["c", 4]])
  go()
  await session.settled()
  expect(graded()).toHaveLength(3)
})

it("leaves the answers that did not get to the server to the next page, and each counts once", async () => {
  const { api, graded } = server()
  const shelf = new Shelf()
  const session = await open(api, answersOf(api, "first", shelf))
  const real = api.grade
  api.grade = async () => Promise.reject(new TypeError("Failed to fetch"))
  await answer(session, 3)
  await session.grade(1)
  await answer(session, 4)
  // A proxy says this while the server starts again.
  api.grade = async () => Promise.reject(new ApiError(404, {}))
  await answersOf(api, "second", shelf).restore()
  api.grade = real
  await answersOf(api, "second", shelf, ["first"]).restore()
  expect(graded()).toEqual([])
  loseNext(api, "grade")
  await answersOf(api, "second", shelf).restore()
  await answersOf(api, "second", shelf).restore()
  expect(graded()).toEqual([["a", 4]])
  expect(shelf.length).toBe(0)
})

it("sends the other answers when an entry is broken or the server fails at one", async () => {
  const { api, graded } = server()
  const shelf = new Shelf()
  const keep = (page: string, key: string) => answersOf(api, page, shelf).keep({ id: `r-${key}`, key, reps: 0, rating: 3, from: 0, to: 0 })
  keep("1", "a")
  const [place] = shelf.map.keys()
  for (const [i, text] of ["[{", "null", "[null]"].entries()) shelf.map.set(`${place}-broken-${i}`, text)
  keep("2", "b")
  shelf.map = new Map([...shelf.map].reverse())
  keep("3", "c")
  const real = api.grade
  api.grade = async (sent) => (sent.key === "b" ? Promise.reject(new ApiError(500, { error: "EACCES" })) : real(sent))
  await answersOf(api, "next", shelf).restore().catch(() => {})
  expect(graded()).toEqual([["a", 3], ["c", 3]])
  api.grade = real
  await answersOf(api, "next", shelf).restore()
  expect(graded()).toEqual([["a", 3], ["c", 3], ["b", 3]])
  expect(shelf.length).toBe(0)
})

it("does not send the answers of one demo to the other one at the same address", async () => {
  const { api, graded } = server()
  const shelf = new Shelf()
  const at = async (base: string, page: string) => {
    vi.resetModules()
    vi.doMock("./base", () => ({ base }))
    const own = await import("./answers")
    return new own.Answers(api, shelf as unknown as Storage, { id: page, open: async () => new Set<string>() })
  }
  onTestFinished(() => void vi.doUnmock("./base"))
  ;(await at("/demo", "first")).keep({ id: "r", key: "a", reps: 0, rating: 3, from: 0, to: 0 })
  await (await at("/en/demo", "second")).restore()
  expect(graded()).toEqual([])
  await (await at("/demo", "third")).restore()
  expect(graded()).toEqual([["a", 3]])
})

it.each([true, false])("does not count an answer that was taken back right before the page was closed, already at the server: %s", async (arrived) => {
  const { api, graded } = server()
  const shelf = new Shelf()
  const session = await open(api, answersOf(api, "first", shelf))
  const real = api.grade
  api.grade = async (sent) => {
    if (arrived) await real(sent)
    return new Promise(() => {})
  }
  session.reveal()
  void session.grade(3)
  void session.undo()
  await new Promise((r) => setTimeout(r, 0))
  api.grade = real
  // What a closing page sends can get lost.
  vi.spyOn(api, "undo").mockRejectedValueOnce(new TypeError("Failed to fetch"))
  session.keep()
  await answersOf(api, "second", shelf).restore()
  expect(graded()).toEqual([])
  expect(shelf.length).toBe(0)
})

it("does not leave an answer that was taken back, or that the server has", async () => {
  const { api } = server()
  const shelf = new Shelf()
  const session = await open(api, answersOf(api, "first", shelf))
  await answer(session, 3)
  expect(shelf.length).toBe(0)
  loseNext(api, "grade")
  await answer(session, 3)
  expect(shelf.length).toBe(1)
  await session.undo()
  expect(shelf.length).toBe(0)
})
