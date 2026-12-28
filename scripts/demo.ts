import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { type Grade4, type Review, dayKey, nextCard, retrievability, scheduleOpts } from "../packages/core/src/index"
import { Vault } from "../packages/core/src/node/index"

const args = process.argv.slice(2)
const target = resolve(args.find((a) => !a.startsWith("--")) ?? ".run/demo-vault")
const source = resolve(import.meta.dirname, "../demo-vault")

const isEmpty = !existsSync(target) || !readdirSync(target).length
if (args.includes("--if-empty") && !isEmpty) process.exit(0)
if (args.includes("--reset")) rmSync(target, { recursive: true, force: true })
if (args.includes("--reset") || isEmpty) {
  mkdirSync(target, { recursive: true })
  cpSync(source, target, { recursive: true, filter: (s) => !s.includes(".fermate") })
}

let seed = 42
const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
const now = new Date()
const vault = await Vault.open(target)
const offsets = [21, 49]
for (const [i, c] of vault.courses.entries()) {
  const exam = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (offsets[i] ?? 60))
  await vault.updateFrontmatter(c.path, { exam: dayKey(exam) })
}

const cards = vault.cards().filter((c) => c.blockId && c.course)
const entries: Review[] = []
const state = new Map<string, ReturnType<typeof nextCard>>()
const days = 40
cards.forEach((c, i) => {
  const intro = days - Math.floor((i / cards.length) * (days - 3))
  const opts = scheduleOpts(vault.courses.find((x) => x.id === c.course))
  for (let d = intro; d >= 1; d--) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() - d, 9 + Math.floor(rand() * 11), Math.floor(rand() * 60))
    const prev = state.get(c.key)
    if ((prev && prev.due.getTime() > at.getTime()) || (!prev && d !== intro) || rand() < 0.12) continue
    const r = prev ? retrievability(prev, at) : 0.6
    const x = rand()
    const rating: Grade4 = x > r ? 1 : x > r * 0.88 ? 2 : x < r * 0.12 ? 4 : 3
    state.set(c.key, nextCard(prev, rating, at, opts))
    entries.push({ id: `seed${entries.length.toString(36)}`, key: c.key, rating, ts: at.toISOString(), ms: 2500 + Math.floor(rand() * 9000), src: "seed" })
  }
})
entries.sort((a, b) => a.ts.localeCompare(b.ts))
await vault.close()
writeFileSync(join(target, ".fermate/reviews.jsonl"), entries.map((e) => JSON.stringify(e)).join("\n") + "\n")
console.log(`Demo vault at ${target}: ${cards.length} reviewed cards, ${entries.length} reviews over ${days} days`)
