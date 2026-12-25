import { readFileSync, readdirSync, rmSync } from "node:fs"
import { join, relative } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { isDeepStrictEqual } from "node:util"
import * as core from "../../../packages/core/src/index"
import { Vault } from "../../../packages/core/src/node/vault"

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

interface Questions {
  links: string[]
  searches: string[]
  ids: string[]
}

async function answers(dir: string, { links, searches, ids }: Questions) {
  const vault = await Vault.open(dir)
  const files = vault.files()
  const notes = files.filter((file) => file.kind === "note").map((file) => file.path)
  const found = {
    files,
    courses: vault.courses,
    cards: vault.cards(),
    tags: vault.tags(),
    noteTags: notes.map((path) => vault.tagsOf(path)),
    backlinks: files.map((file) => vault.backlinks(file.path)),
    links: [undefined, ...notes].map((from) => links.map((link) => vault.resolve(link, from) ?? null)),
    searches: searches.map((text) => vault.search(text, 20)),
    blocks: ids.map((id) => vault.locateBlock(id) ?? null),
  }
  await vault.close()
  return found
}

/** What a vault answers with the index that Rust left there, and with one of its own. */
async function vault(dir: string, questions: Questions) {
  const index = join(dir, ".gyrus/index.db")
  const schema = () => {
    const db = new DatabaseSync(index)
    const version = db.prepare("PRAGMA user_version").get()!.user_version
    db.close()
    return version
  }
  const before = schema()
  const shared = await answers(dir, questions)
  const keptIndex = schema() === before
  rmSync(join(dir, ".gyrus"), { recursive: true })
  return { keptIndex, shared, own: await answers(dir, questions) }
}

const errorKind = (e: Error) => ("code" in e ? "File" : e.message.startsWith("Invalid path") ? "InvalidPath" : e.constructor.name.replace("Error", ""))

/** Runs the steps one after the other. Returns what each gave and every file at the end, both with the same names for new ids. */
async function writes(dir: string, steps: [name: string, path: string, ...args: never[]][]) {
  const vault = await Vault.open(dir)
  const hashOf = (path: string) => vault.read(path).hash
  const run: Record<string, (path: string, ...args: never[]) => unknown> = {
    write: (path, content, base) => vault.write(path, content, { any: undefined, new: null, current: base === "current" ? hashOf(path) : "", other: "other" }[base as string]),
    updateFrontmatter: (path, patch) => vault.updateFrontmatter(path, Object.fromEntries(patch)),
    writeBinary: (path, text) => vault.writeBinary(path, Buffer.from(text)),
    async ensureIds(path) {
      const tempIds = vault.cards().filter((card) => card.path === path && !card.blockId).map((card) => card.tempId)
      const ids = await vault.ensureIds(path, tempIds)
      return tempIds.map((id) => ids.get(id))
    },
  }
  const results: unknown[] = []
  for (const [name, path, ...args] of steps) {
    try {
      const result = await (run[name] ?? (vault as never as typeof run)[name].bind(vault))(path, ...args)
      const { hash, content: _, ...rest } = Object(result)
      results.push(hash ? { ...rest, isCurrent: hash === hashOf(rest.path ?? path) } : (result ?? null))
    } catch (e) {
      results.push(errorKind(e as Error))
    }
  }
  await vault.close()
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name))
  const notes = files.map((file) => [relative(dir, file), file] as const).filter(([path]) => !path.startsWith(".gyrus"))
  const answer = JSON.stringify({ results, files: Object.fromEntries(notes.map(([path, file]) => [path, readFileSync(file, "latin1")])) })
  const newIds = [...new Set(results.flat().filter((id) => /^g-[0-9a-z]{6}$/.test(String(id))))]
  return JSON.parse(newIds.reduce<string>((text, id, i) => text.replaceAll(id as string, `new-${i}`), answer))
}

const functions = { ...core, assignIds, study, vault, writes } as unknown as Record<string, (...args: unknown[]) => unknown>
const differences: unknown[] = []

async function compare(line: string) {
  const [name, args, rust] = JSON.parse(line)
  const reference = JSON.parse(JSON.stringify(await functions[name](...args)))
  if (differences.length < 10 && !isDeepStrictEqual(reference, rust)) differences.push({ function: name, args, reference, rust })
}

// node:readline also splits at U+2028, which JSON strings may contain unescaped.
let rest = ""
for await (const chunk of process.stdin.setEncoding("utf8")) {
  const lines = (rest + chunk).split("\n")
  rest = lines.pop()!
  for (const line of lines) await compare(line)
}
process.stdout.write(JSON.stringify(differences))
