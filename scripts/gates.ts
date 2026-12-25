/**
 * Measures the release gates of SPEC.md with both cores on 10,000 notes, which it writes to a new folder and keeps there:
 *   pnpm gates /tmp/gates --release
 * What follows the folder is passed to cargo.
 */
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Vault, unlinked } from "../packages/core/src/node/index"

const NOTES = 10_000
const [dir, ...flags] = process.argv.slice(2)
if (!dir) throw new Error("Which folder?")

let seed = 42
const random = (below: number) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * below)
const SYLLABLES = ["ba", "cel", "di", "en", "fü", "gra", "ho", "in", "ka", "lo", "mi", "nu", "or", "pa", "re", "sta", "ti", "un", "vo", "zy"]
const common = "the a of and in is die der das und ein eine von zu im Zelle cell".split(" ")
const words = [...common, ...Array.from({ length: 20_000 }, () => Array.from({ length: 2 + random(3) }, () => SYLLABLES[random(20)]).join(""))]
/** As in a language, the word in place n is used 1/n as often as the first. */
const word = () => words[Math.floor(words.length ** (random(1e6) / 1e6)) - 1]
const text = (length: number) => Array.from({ length }, word).join(" ")
const path = (n: number) => `Folder ${n % 100}/Note ${n}.md`

function note(n: number): string {
  const lines = Array.from({ length: 25 }, (_, i) => {
    if (i % 5 === 0) return `- ${text(3)} >> ${text(5)}${n % 2 ? ` ^g-${(n * 25 + i).toString(36).padStart(6, "0")}` : ""}`
    if (i % 12 === 3) return `- ${text(4)} [[Note ${random(10) ? random(NOTES) : 7}]] #${words[random(200)]}`
    return i === 11 ? `- 细胞分裂${text(2)}` : `- ${text(9)}`
  })
  return `---\naliases: [Alias ${n}]\ntags: [${word()}]\n---\n# ${text(3)}\n\n${lines.join("\n")}\n`
}

if (!existsSync(dir)) {
  for (let i = 0; i < 100; i++) mkdirSync(join(dir, `Folder ${i}`), { recursive: true })
  for (let i = 0; i < NOTES; i++) writeFileSync(join(dir, path(i)), note(i))
  const start = performance.now()
  await (await Vault.open(dir)).close()
  console.log(`first indexing ${Math.round(performance.now() - start)} ms`)
}

/** The median and the slowest of nine runs. */
function measure(name: string, run: () => { length: number }) {
  let found = 0
  const times = Array.from({ length: 9 }, () => {
    const start = performance.now()
    found = run().length
    return performance.now() - start
  }).sort((a, b) => a - b)
  console.log(`${name.padEnd(28)} ${times[4].toFixed(1).padStart(7)} ms, slowest ${times[8].toFixed(1).padStart(7)} ms, ${found} found`)
}

console.log("TypeScript")
const start = performance.now()
const vault = await Vault.open(dir)
const cards = vault.cards().length
console.log(`open from the index with ${cards} cards ${Math.round(performance.now() - start)} ms`)
for (const q of ["a", "c", "the", "the a", "ce", "cell", "Zelle die", "gra", "fünu", "Note 77", "Alias 77", "42", "细胞", "分裂", "nothinglikethis"]) {
  measure(`search ${q}`, () => vault.search(q))
}
measure("resolve", () => [vault.resolve("Note 9999")])
measure("backlinks, many links", () => vault.backlinks(path(7)))
measure("backlinks, few links", () => vault.backlinks(path(8)))
measure("unlinked", () => unlinked(vault, path(8)))
measure("tags", () => vault.tags())
measure("files", () => vault.files())
await vault.close()

console.log("\nRust")
execFileSync("cargo", ["run", "--locked", ...flags, "--example", "gates", "--", dir], { stdio: "inherit" })
