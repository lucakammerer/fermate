import { isDeepStrictEqual } from "node:util"
import * as core from "../../../packages/core/src/index"

/** The random ids are compared as the temporary ids they stand for. */
function assignIds(path: string, source: string, tempIds: string[]): string {
  const assigned = core.assignIds(path, source, tempIds)
  return [...assigned.ids].reduce((s, [tempId, id]) => s.replace(`^${id}`, `^${tempId}`), assigned.source)
}

interface Study {
  zone: string
  logs: string[]
  courses: [path: string, frontmatter: Record<string, unknown>, title: string][]
  cards: core.CardRef[]
  now: number
  course?: string
  horizon: number
}

/** The first day, the number of days and those with reviews. Most of a year has none. */
const daysWithReviews = (days: core.DayCount[]) => [days[0].day, days.length, days.filter((d) => d.count)]

/** Everything a vault does with its logs. Dates are milliseconds. */
function study({ zone, logs, courses: notes, cards, now, course, horizon }: Study) {
  if (process.env.TZ !== zone) process.env.TZ = zone
  const entries = core.parseLog(...logs)
  const courses = notes.map((note) => core.courseFromNote(...note))
  const optsFor = (key: string) => core.scheduleOpts(courses.find((c) => c.id === cards.find((card) => card.key === key)?.course))
  const states = core.replay(entries, optsFor)
  const scheduled = [...states].map(([key, { card, history }]) => {
    const { elapsed_days: _, ...rest } = card
    const next = Object.values(core.preview(card, new Date(now), optsFor(key)))
    return [key, { card: { ...rest, due: +card.due, last_review: +card.last_review! }, history, next: next.map(Number) }]
  })
  const stats = core.computeStats(cards, states, courses, new Date(now))
  return {
    courses,
    states: Object.fromEntries(scheduled),
    undo: core.lastReview(entries)?.id,
    queue: core.dueQueue(cards as core.CardRow[], states, courses, new Date(now), course).map((card) => card.key),
    stats: { ...stats, heatmap: daysWithReviews(stats.heatmap), forecast: daysWithReviews(stats.forecast) },
    plan: core.studyPlan(cards, states, courses, new Date(now), horizon),
  }
}

const functions = { ...core, assignIds, study } as unknown as Record<string, (...args: unknown[]) => unknown>
const differences: unknown[] = []

function compare(line: string) {
  const [name, args, rust] = JSON.parse(line)
  const reference = JSON.parse(JSON.stringify(functions[name](...args)))
  if (differences.length < 10 && !isDeepStrictEqual(reference, rust)) differences.push({ function: name, args, reference, rust })
}

// node:readline also splits at U+2028, which JSON strings may contain unescaped.
let rest = ""
for await (const chunk of process.stdin.setEncoding("utf8")) {
  const lines = (rest + chunk).split("\n")
  rest = lines.pop()!
  lines.forEach(compare)
}
process.stdout.write(JSON.stringify(differences))
