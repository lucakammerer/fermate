// 10,000 notes with 50,000 cards and a review log of some years: node recheck/large.mjs <folder>
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const dir = process.argv[2]
let seed = 42
const random = (below) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * below)
const words = Array.from({ length: 20_000 }, () => Array.from({ length: 2 + random(3) }, () => ["ba", "cel", "di", "en", "fü", "gra", "ho", "in"][random(8)]).join(""))
const text = (n) => Array.from({ length: n }, () => words[Math.floor(words.length ** (random(1e6) / 1e6)) - 1]).join(" ")
const log = []
for (let f = 0; f < 100; f++) mkdirSync(join(dir, `Folder ${f}`), { recursive: true })
for (let n = 0; n < 10_000; n++) {
  const lines = Array.from({ length: 60 }, (_, i) => {
    if (i % 12) return i % 7 ? `- ${text(12)}` : `- ${text(6)} [[Note ${random(10_000)}]]`
    const id = `g-${(n * 60 + i).toString(36).padStart(6, "0")}`
    for (let r = 0; r < 4; r++) log.push(JSON.stringify({ id: `r${log.length}`, key: `${id}:f`, rating: 3, ts: new Date(Date.UTC(2026, 0, 1 + r * 20, 8, 0, log.length % 60)).toISOString(), ms: 4000, src: "web" }))
    return `- ${text(4)} >> ${text(12)} ^${id}`
  })
  writeFileSync(join(dir, `Folder ${n % 100}/Note ${n}.md`), `---\ntags: [${text(1)}]\n---\n# ${text(4)}\n\n${lines.join("\n")}\n`)
}
mkdirSync(join(dir, ".fermate"))
writeFileSync(join(dir, ".fermate/reviews.jsonl"), `${log.join("\n")}\n`)
console.log(`${log.length} reviews`)
