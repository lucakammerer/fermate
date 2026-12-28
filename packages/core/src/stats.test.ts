import { afterEach, expect, it, vi } from "vitest"
import { courseFromNote, scheduleOpts } from "./course"
import { type Review, replay } from "./schedule"
import { computeStats, dueQueue, studyPlan } from "./stats"
import type { CardRow } from "./types"

afterEach(() => vi.unstubAllEnvs())

const course = courseFromNote("Bio/course.md", { new_per_day: 7.5 }, "Bio")
const cards = Array.from({ length: 10 }, (_, i) => ({ key: `k${i}`, course: "Bio" }) as CardRow)
const states = (times: string[], keyOf = (i: number) => `k${i}`) =>
  replay(times.map((ts, i): Review => ({ id: `r${i}`, key: keyOf(i), rating: 1, ts })), () => ({ retention: 0.9 }))

it("counts a card on the local day it is due when the clocks change", () => {
  vi.stubEnv("TZ", "Europe/Berlin")
  const now = new Date("2026-03-28T11:00:00Z")
  const due = states(["2026-03-29T22:10:00Z"])
  expect(computeStats(cards, due, [], now).forecast.filter((d) => d.count)).toEqual([{ day: "2026-03-30", count: 1 }])
  expect(studyPlan(cards, due, [course], now).days.filter((d) => d.items[0]?.reviews).map((d) => d.day)).toEqual(["2026-03-30"])
})

it("plans as many new cards for today as the queue has", () => {
  const now = new Date(2026, 9, 19, 12)
  const learned = states(Array(4).fill(new Date(2026, 9, 19, 9).toISOString()))
  const queued = dueQueue(cards, learned, [course], now).filter((c) => !learned.has(c.key)).length
  expect(queued).toBe(3)
  expect(studyPlan(cards, learned, [course], now).days.map((d) => d.items[0]?.new ?? 0).slice(0, 3)).toEqual([queued, 3, 0])
})

it("brings all new cards before the exam while they are learned one after the other", () => {
  const now = new Date(2026, 9, 19, 12)
  const soon = courseFromNote("Bio/course.md", { exam: "2026-10-22", new_per_day: 1 }, "Bio")
  for (const learned of [0, 5, 9]) {
    const done = states(Array(learned).fill(new Date(2026, 9, 19, 9).toISOString()))
    const queued = dueQueue(cards, done, [soon], now).filter((c) => !done.has(c.key)).length
    expect(queued).toBe(10 - learned)
    expect(studyPlan(cards, done, [soon], now).days[0].items[0].new).toBe(queued)
  }
})

it("plans for today what the queue has, also without a course and after an exam", () => {
  const now = new Date(2026, 9, 19, 12)
  const loose = Array.from({ length: 30 }, (_, i) => ({ key: `k${i}` }) as CardRow)
  const learned = states([...Array(4).fill(new Date(2026, 9, 19, 9).toISOString()), "2026-10-01T08:00:00Z"])
  const over = courseFromNote("Bio/course.md", { exam: "2026-10-19" }, "Bio")
  for (const [all, courses] of [[loose, []], [loose, [course]], [cards, [over]]] as const) {
    const { days } = studyPlan([...all], learned, [...courses], now)
    const items = days[0].items
    expect(items).toHaveLength(1)
    expect(items[0].reviews + items[0].new).toBe(dueQueue([...all], learned, [...courses], now).length)
  }
  expect(studyPlan(loose, learned, [], now).days.map((d) => d.items[0]?.new ?? 0).slice(0, 3)).toEqual([16, 9, 0])
})

it("still gives new cards after reviews on a device whose clock is years ahead", () => {
  const now = new Date(2026, 9, 19, 12)
  const ahead = states(Array(7).fill("2099-01-01T08:00:00Z"))
  expect(dueQueue(cards, ahead, [course], now)).toHaveLength(3)
  expect(studyPlan(cards, ahead, [course], now).days[0].items[0].new).toBe(3)
})

it("keeps a card for the day before the exam when the clocks change on it", () => {
  vi.stubEnv("TZ", "Europe/Berlin")
  const exam = courseFromNote("Bio/course.md", { exam: "2026-03-30" }, "Bio")
  const review: Review = { id: "r", key: "k0", rating: 4, ts: "2026-03-28T08:00:00Z" }
  expect(replay([review], () => scheduleOpts(exam)).get("k0")?.card.due).toEqual(new Date(2026, 2, 29))
})

it("keeps the highest and the lowest retention", () => {
  for (const retention of [0.7, 0.99]) expect(courseFromNote("Bio/course.md", { retention }, "Bio").retention).toBe(retention)
})

it("makes a queue of 150,000 new cards at once", () => {
  const many = Array.from({ length: 150_000 }, (_, i) => ({ key: `n${i}`, course: "Bio" }) as CardRow)
  const soon = courseFromNote("Bio/course.md", { exam: "2026-10-20" }, "Bio")
  const start = performance.now()
  expect(dueQueue(many, new Map(), [soon], new Date(2026, 9, 19, 12))).toHaveLength(150_000)
  expect(performance.now() - start).toBeLessThan(2000)
})

it("counts more than a year of studying without a pause", () => {
  const days = Array.from({ length: 400 }, (_, i) => new Date(2026, 9, 18 - i, 12).toISOString())
  expect(computeStats(cards, states(days, () => "k0"), [], new Date(2026, 9, 19, 12)).streak).toBe(400)
})
