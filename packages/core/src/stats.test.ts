import { afterEach, expect, it, vi } from "vitest"
import { courseFromNote } from "./course"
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

it("counts more than a year of studying without a pause", () => {
  const days = Array.from({ length: 400 }, (_, i) => new Date(2026, 9, 18 - i, 12).toISOString())
  expect(computeStats(cards, states(days, () => "k0"), [], new Date(2026, 9, 19, 12)).streak).toBe(400)
})
