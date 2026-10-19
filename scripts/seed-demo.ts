import { writeFileSync, mkdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { type Grade4, type Review, examStart, nextCard, retrievability } from "../packages/core/src/index"
import { Vault } from "../packages/core/src/node/index"

const root = resolve(process.argv[2] ?? "demo-vault")
const assign = process.argv.includes("--assign-ids")
let seed = 42
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)

const vault = await Vault.open(root)
if (assign) {
  const byPath = new Map<string, string[]>()
  for (const c of vault.cards()) if (!c.blockId && rand() < 0.72) byPath.set(c.path, [...(byPath.get(c.path) ?? []), c.tempId])
  for (const [path, temps] of byPath) await vault.ensureIds(path, temps)
}

const now = new Date()
const cards = vault.cards().filter((c) => c.blockId && !c.path.includes("highlights"))
const entries: Review[] = []
const state = new Map<string, ReturnType<typeof nextCard>>()
const order = [...cards].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
const start = 40
order.forEach((c, i) => {
  const intro = start - Math.floor((i / order.length) * (start - 3))
  const course = vault.courses.find((x) => x.id === c.course)
  const opts = { retention: course?.retention ?? 0.9, exam: course?.exam ? examStart(course.exam) : undefined, examMode: course?.examMode }
  for (let d = intro; d >= 1; d--) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - d, 9 + Math.floor(rand() * 11), Math.floor(rand() * 60))
    const prev = state.get(c.key)
    if (prev && prev.due.getTime() > day.getTime()) continue
    if (!prev && d !== intro) continue
    if (rand() < 0.12) continue
    const r = prev ? retrievability(prev, day) : 0.6
    const x = rand()
    const rating: Grade4 = x > r ? 1 : x > r * 0.88 ? 2 : x < r * 0.12 ? 4 : 3
    state.set(c.key, nextCard(prev, rating, day, opts))
    entries.push({ id: `seed${entries.length.toString(36)}`, key: c.key, rating, ts: day.toISOString(), ms: 2500 + Math.floor(rand() * 9000), src: "seed" })
  }
})
entries.sort((a, b) => a.ts.localeCompare(b.ts))
mkdirSync(join(root, ".gyrus"), { recursive: true })
writeFileSync(join(root, ".gyrus/reviews.jsonl"), entries.map((e) => JSON.stringify(e)).join("\n") + "\n")
await vault.close()
console.log(`${cards.length} cards with ids, ${entries.length} reviews written to ${root}/.gyrus/reviews.jsonl`)
