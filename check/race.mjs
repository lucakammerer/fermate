/** One vault in this process, one program outside. node race.mjs <tree> <edit|move|save|replace> <seconds> <longest pause outside in ms> */
import fs, { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { basename, join, resolve } from "node:path"
import { core, missing, node, say, sleep, vaultWith } from "./common.mjs"
import { createHash } from "node:crypto"

const [tree, mode, seconds, pause] = process.argv.slice(2)
const label = basename(resolve(tree))
const { Vault } = await core(tree)
const pad = (n) => String(n).padStart(5, "0")
const dir = vaultWith({ "links.md": "# Links\n", "n00000.md": "# Note\n" })
const log = `${dir}.log`
writeFileSync(log, "")

// From the start of the last look at the note until the new one is in its place.
const window = []
const { readFileSync: read, renameSync: rename } = fs
let looked = 0
fs.readFileSync = (...a) => ((looked = performance.now()), read(...a))
fs.renameSync = (...a) => {
  rename(...a)
  window.push(performance.now() - looked)
}
syncBuiltinESMExports()

const v = await Vault.open(dir, { watch: true })
const reported = new Map()
v.on("event", (e) => e.type === "file" && reported.set(e.path, e.deleted ? undefined : e.hash))
const isWhole = mode === "save" || mode === "replace"
const outside = node("outside.mjs", [isWhole ? mode : "append", dir, log, pause, isWhole ? "n00000.md" : ""])
await outside.says("running")
const sure = []
const errors = {}
const attempt = async (run) => {
  try {
    await run()
    return true
  } catch (e) {
    const what = `${e.constructor.name} ${e.code ?? e.message.replace(/n\d+|\d+/g, "N").slice(0, 60)}`
    errors[what] = (errors[what] ?? 0) + 1
    return false
  }
}
let n = 0
let slowest = 0
const end = performance.now() + seconds * 1000
for (; performance.now() < end; n++) {
  const start = performance.now()
  const line = `- inside ${n}`
  const k = Math.floor(n / 150)
  if (mode === "edit") {
    const note = `n${pad(k)}.md`
    if (!existsSync(join(dir, note))) await v.write(note, "# Note\n", null)
    if (n % 3 === 0) {
      const { content, hash } = v.read(note)
      if (await attempt(() => v.write(note, `${content}${line}\n`, hash))) sure.push(line)
    } else if (await attempt(() => v.append(note, line))) sure.push(line)
  } else if (mode === "move") {
    const [a, b] = [`n${pad(2 * k)}.md`, `Folder/n${pad(2 * k + 1)}.md`]
    if (n % 150 === 0) {
      await attempt(() => v.write(a, "# Note\n", null))
      await attempt(() => v.append("links.md", `- [[${a.slice(0, -3)}]] ${n}`))
    }
    const [from, to] = existsSync(join(dir, a)) ? [a, b] : [b, a]
    await attempt(() => v.rename(from, to))
    if (n % 150 === 149) await attempt(() => v.trash(to))
  } else await attempt(() => v.append("n00000.md", line))
  slowest = Math.max(slowest, performance.now() - start)
  await sleep(Math.random() * 3)
}
outside.stdin.write("stop")
await outside.done
await sleep(2500)
const stale = [...reported].filter(([p, h]) => h !== (existsSync(join(dir, p)) ? createHash("sha1").update(read(join(dir, p), "utf8")).digest("hex") : undefined))
await v.close()
window.sort((a, b) => a - b)
say(`${label} ${mode}: ${n} calls inside, slowest ${Math.round(slowest)} ms, errors`, errors)
say(`window in ms: median ${window[window.length >> 1]?.toFixed(3)}, 99% ${window[Math.floor(window.length * 0.99)]?.toFixed(3)}, longest ${window.at(-1)?.toFixed(3)}`)
if (isWhole) say(outside.text.split("\n").find((l) => l.startsWith("RESULT")))
else {
  const out = readFileSync(log, "utf8").split("\n").filter(Boolean)
  const [gone, own] = [missing(dir, out), missing(dir, sure)]
  say(`RESULT outside ${out.length} lines confirmed, ${gone.length} lost. inside ${sure.length} confirmed, ${own.length} lost`)
}
say(`last event is not what is on the disk for ${stale.length} of ${reported.size} files`)
rmSync(dir, { recursive: true, force: true })
process.exit(0)
