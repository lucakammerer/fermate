import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { isDeepStrictEqual } from "node:util"
import * as core from "../../../packages/core/src/index"
import { dailyNote, linkMention, preview, saveAttachment, tagged, unlinked } from "../../../packages/core/src/node/notes"
import { applyPlan, resolvePlan } from "../../../packages/core/src/node/plan"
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
  previews: string[]
  tags: string[]
  zone: string
  now: number
}

const dueCard = ({ state, due, reps, intervals }: core.DueCard) => [state, due ?? null, reps, ...Object.values(intervals)].map((x) => (typeof x === "string" ? Date.parse(x) : x))

/** What a vault says about its cards. */
function schedule(vault: Vault, now: Date) {
  const folders = [undefined, "", "Bio", "Bio/Äpfel"]
  const paths = [undefined, "", "Cell.md", "Bio/"]
  return {
    cards: vault.cards().map((card) => dueCard(vault.toDue(card, now))),
    undo: core.lastReview([...vault.reviewEntries()])?.id ?? null,
    queues: folders.map((course) => paths.map((path) => vault.due({ course, path, now, limit: 30 }).map((card) => [card.key, ...dueCard(card)]))),
    stats: folders.map((course) => {
      const stats = vault.stats(course, now)
      return { ...stats, heatmap: daysWithReviews(stats.heatmap), forecast: daysWithReviews(stats.forecast) }
    }),
    plan: vault.plan(now),
  }
}

function previewOrError(vault: Vault, target: string, from: string) {
  try {
    return preview(vault, target, from)
  } catch (e) {
    return errorKind(e as Error)
  }
}

async function answers(dir: string, { links, searches, ids, previews, tags, zone, now }: Questions) {
  process.env.TZ = zone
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
    links: [undefined, ...notes].map((from) => links.map((link) => [false, true].map((isMarkdown) => Object.values(vault.lead(link, from, isMarkdown) ?? {})))),
    searches: searches.map((text) => vault.search(text, 20)),
    blocks: ids.map((id) => vault.locateBlock(id) ?? null),
    previews: notes.map((from) => previews.map((target) => previewOrError(vault, target, from))),
    tagged: tags.map((tag) => tagged(vault, tag)),
    mentions: files.map((file) => unlinked(vault, file.path)),
    schedule: schedule(vault, new Date(now)),
  }
  await vault.close()
  return found
}

/** What a vault answers with the index that Rust left there, and with one of its own. */
async function vault(dir: string, questions: Questions) {
  const index = join(dir, ".fermate/index.db")
  const schema = () => {
    const db = new DatabaseSync(index)
    const version = db.prepare("PRAGMA user_version").get()!.user_version
    db.close()
    return version
  }
  const before = schema()
  const shared = await answers(dir, questions)
  const keptIndex = schema() === before
  for (const end of ["", "-wal", "-shm"]) rmSync(index + end, { force: true })
  return { keptIndex, shared, own: await answers(dir, questions) }
}

const errorKind = (e: Error) => ("code" in e ? "File" : e.message.startsWith("Invalid path") ? "InvalidPath" : e.constructor.name.replace("Error", ""))

/** The logs of a vault, with the same names for the ids that it gave. */
function reviewLogs(dir: string) {
  const names = readdirSync(join(dir, ".fermate")).filter((name) => name.endsWith(".jsonl")).sort()
  const logs = names.map((name) => [name, readFileSync(join(dir, ".fermate", name), "utf8")])
  const ids = [...new Set(logs.flatMap(([, log]) => log.match(/\b[ru][0-9a-z]{9,}\b/g) ?? []))]
  const parse = (line: string) => {
    try {
      return JSON.parse(ids.reduce((line, id, i) => line.replaceAll(id, `review-${i}`), line))
    } catch {
      return line
    }
  }
  return logs.map(([name, log]) => [name, log.split("\n").map(parse)])
}

/** Runs the steps one after the other and deletes the vault. Returns what each gave and every file at the end, both with the same names for new ids. */
async function writes(dir: string, steps: [name: string, path: string, ...args: never[]][], zone: string) {
  process.env.TZ = zone
  let now = 0
  const vault = await Vault.open(dir, { now: () => new Date(now) })
  const hashOf = (path: string) => vault.read(path).hash
  const run: Record<string, (path: string, ...args: never[]) => unknown> = {
    write: (path, content, base) => vault.write(path, content, { any: undefined, new: null, current: base === "current" ? hashOf(path) : "", other: "other" }[base as string]),
    updateFrontmatter: (path, patch) => vault.updateFrontmatter(path, Object.fromEntries(patch)),
    writeBinary: (path, text) => vault.writeBinary(() => path, Buffer.from(text)),
    async ensureIds(path) {
      const tempIds = vault.cards().filter((card) => card.path === path && !card.blockId).map((card) => card.tempId)
      const ids = await vault.ensureIds(path, tempIds)
      return tempIds.map((id) => ids.get(id))
    },
    async grade(key, rating, time, ms) {
      now = time
      const card = await vault.grade(key, rating, { ms: ms ?? undefined, src: "test" })
      return [...card.key.split(":"), ...dueCard(card)]
    },
    async undo(_, time) {
      now = time
      return (await vault.undo())?.key.split(":")
    },
    importReviews: (_, reviews) => vault.importReviews(reviews),
    linkMention: (path, line, target) => linkMention(vault, path, line, target),
    saveAttachment: (name, text) => saveAttachment(vault, name, Buffer.from(text)),
    dailyNote(_, time) {
      now = time
      return dailyNote(vault)
    },
    async applyPlan(_, files: [path: string, content: string][]) {
      const plan = { files: files.map(([path, content]) => ({ path, content })), reviews: [], warnings: [] }
      return [resolvePlan(vault, plan), await applyPlan(vault, plan)]
    },
    changeLog(name, text, flag) {
      if (flag) writeFileSync(join(dir, ".fermate", name), text, { flag })
      else rmSync(join(dir, ".fermate", name), { force: true })
      return vault.loadReviews()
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
  const notes = files.map((file) => [relative(dir, file), file] as const).filter(([path]) => !path.startsWith(".fermate"))
  const answer = JSON.stringify({ results, logs: reviewLogs(dir), files: Object.fromEntries(notes.map(([path, file]) => [path, readFileSync(file, "latin1")])) })
  // All vaults of a test together would take several hundred megabytes.
  rmSync(dir, { recursive: true })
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
