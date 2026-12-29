// The watcher with many folders: tsx check/watch.mjs <ref>
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { monitorEventLoopDelay } from "node:perf_hooks"
import { setTimeout as sleep } from "node:timers/promises"
import { pathToFileURL } from "node:url"
const require = createRequire(join(process.cwd(), "packages/core/package.json"))
const { FSWatcher } = await import(pathToFileURL(require.resolve("chokidar")).href)
const { Vault } = await import(pathToFileURL(join(process.cwd(), "packages/core/src/node/index.ts")).href)

let listed = 0
const real = FSWatcher.prototype._readdirp
FSWatcher.prototype._readdirp = function (...args) {
  listed++
  return real.apply(this, args)
}
const ref = process.argv[2]
const [FOLDERS, EACH] = [500, 20]
const root = realpathSync(mkdtempSync(join(tmpdir(), "check-")))
const dir = (i) => join(root, `F${Math.floor(i / 25)}`, `S${i}`)
for (let i = 0; i < FOLDERS; i++) {
  mkdirSync(dir(i), { recursive: true })
  for (let k = 0; k < EACH; k++) writeFileSync(join(dir(i), `Note ${i} ${k}.md`), `# Note ${i} ${k}\n\n- q ${i} ${k} >> a\n`)
}
const say = (text) => console.log(`RESULT ${ref} ${text}`)
const delay = monitorEventLoopDelay({ resolution: 10 })
const phase = async (name, job) => {
  delay.reset()
  listed = 0
  const cpu = process.cpuUsage()
  const start = performance.now()
  await job()
  const took = performance.now() - start
  const { user, system } = process.cpuUsage(cpu)
  say(`${name}: ${Math.round(took)} ms, cpu ${Math.round((user + system) / 10 / took)} %, longest pause ${Math.round(delay.max / 1e6)} ms, folders listed ${listed}`)
}
delay.enable()
let vault
await phase("open", async () => (vault = await Vault.open(root, { watch: true })))
const events = []
vault.on("event", (e) => events.push(e))
await phase("quiet right after the start, 15 s", () => sleep(15_000))
say(`events in that time ${events.length}`)
events.length = 0
await phase("quiet later, 10 s", () => sleep(10_000))
say(`events in that time ${events.length}`)
events.length = 0
const touched = new Set()
let n = 0
await phase("a sync changes, adds and moves for 20 s", async () => {
  for (const end = Date.now() + 20_000; Date.now() < end; n++) {
    const i = (n * 7) % FOLDERS
    const file = join(dir(i), `Note ${i} 1.md`)
    writeFileSync(file, `# changed ${n}\n`)
    touched.add(file)
    if (n % 3 === 0) {
      const folder = join(root, `New ${n}`)
      mkdirSync(folder)
      writeFileSync(join(folder, `Fresh ${n}.md`), `# fresh ${n}\n`)
      touched.add(join(folder, `Fresh ${n}.md`))
    }
    if (n % 6 === 0 && n / 6 < FOLDERS) {
      const m = n / 6
      const [a, b] = [join(dir(m), `Note ${m} 2.md`), join(dir((m + 9) % FOLDERS), `Moved ${m}.md`)]
      renameSync(a, b)
      touched.add(a).add(b)
    }
    await sleep(50)
  }
})
const disk = () => readdirSync(root, { recursive: true }).filter((p) => p.endsWith(".md")).sort()
const known = () => vault.files().map((f) => f.path).sort()
const wrong = () => {
  const [d, k] = [new Set(disk()), new Set(known())]
  return [[...d].filter((p) => !k.has(p)).length, [...k].filter((p) => !d.has(p)).length]
}
const from = performance.now()
say(`right after it: missing, too many: ${wrong()}`)
await phase("until the index is right, at most 30 s", async () => {
  for (const end = Date.now() + 30_000; Date.now() < end && wrong().some(Boolean); ) await sleep(200)
})
say(`after ${Math.round(performance.now() - from)} ms: missing, too many: ${wrong()}`)
await sleep(3000)
const foreign = events.filter((e) => e.path && !touched.has(join(root, e.path)))
say(`events ${events.length}, about files that nobody touched ${foreign.length} ${JSON.stringify(foreign.slice(0, 3))}, ${n} rounds`)
await phase("quiet at the end, 10 s", () => sleep(10_000))
await vault.close()
process.exit()
