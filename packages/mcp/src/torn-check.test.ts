import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import fs, { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { monitorEventLoopDelay } from "node:perf_hooks"
import { Vault } from "@fermate/core/node"
import { afterEach, expect, it, vi } from "vitest"
import { addCards } from "./cards"

const cleanup: (() => unknown)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  syncBuiltinESMExports()
  for (const f of cleanup.splice(0).reverse()) await f()
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const note = (what: string, value: unknown) => console.log(`PROBE ${what}: ${JSON.stringify(value)}`)

function vaultWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "fermate-check-"))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
    const before = Date.now() / 1000 - 60
    try {
      utimesSync(join(dir, path), before, before)
    } catch {
      // Some mounts let only the owner set a time.
    }
  }
  return dir
}

async function open(dir: string, watch = false) {
  const v = await Vault.open(dir, { watch })
  cleanup.push(() => v.close())
  return v
}

/** The clock of the disk is `ms` ahead of the one of this computer. */
function diskAhead(ms: number) {
  const now = Date.now
  vi.spyOn(Date, "now").mockImplementation(() => now() - ms)
}

async function ownWrites(v: Vault) {
  const outcome = async (run: () => Promise<unknown>) => run().then((r) => r, (e) => `${(e as Error).name}: ${(e as Error).message}`)
  const grade = await outcome(async () => (await v.grade(v.cards()[0].key, 3)).reps)
  const added = await outcome(async () => (await addCards(v, "b.md", [{ front: "one", back: "two" }])).cards.length)
  await outcome(() => v.append("c.md", "- three >> four"))
  return { grade, added, appended: v.cards().filter((c) => c.path === "c.md").length }
}
const OWN = { "a.md": "- q >> a\n", "b.md": "# b\n", "c.md": "# c\n" }
const FINE = { grade: 1, added: 1, appended: 1 }

it.each([0, 10, 50, 100, 200, 300, 400, 500, 5000, -100, -5000])("own writes are in the index at once with the clock of the disk %i ms ahead", async (ahead) => {
  const dir = vaultWith(OWN)
  await sleep(400)
  const v = await open(dir)
  if (ahead) diskAhead(ahead)
  const found = await ownWrites(v)
  note(`own writes, disk ${ahead} ms ahead`, found)
  expect(found).toEqual(FINE)
})

it("own writes are in the index at once where no time can be set", async () => {
  const v = await open(vaultWith(OWN))
  vi.spyOn(fs, "futimesSync").mockImplementation(() => {
    throw Object.assign(new Error("EPERM"), { code: "EPERM" })
  })
  syncBuiltinESMExports()
  const found = await ownWrites(v)
  note("own writes without futimes", found)
  expect(found).toEqual(FINE)
})

it("a note that a program adds to all the time still shows up", async () => {
  const dir = vaultWith({ "a.md": "- q >> a\n" })
  const v = await open(dir, true)
  const seen: number[] = []
  for (let i = 0; i < 40; i++) {
    fs.appendFileSync(join(dir, "a.md"), `- q${i} >> a${i}\n`)
    await sleep(120)
    seen.push(v.cards().length)
  }
  note("cards seen during 40 appends", seen)
  expect(seen.at(-1)).toBeGreaterThan(1)
})

it("the time of a note never goes back", async () => {
  const dir = vaultWith({ "a.md": "old\n" })
  const v = await open(dir)
  const back: number[] = []
  for (let i = 0; i < 5; i++) {
    writeFileSync(join(dir, "a.md"), `typed ${i}\n`)
    const before = statSync(join(dir, "a.md")).mtimeMs
    await v.append("a.md", "mine")
    back.push(Math.round(statSync(join(dir, "a.md")).mtimeMs - before))
  }
  note("new time minus the one it replaced", back)
  expect(Math.min(...back)).toBeGreaterThanOrEqual(0)
})

it("cp -u in both directions keeps the change of Fermate", async () => {
  const [laptop, server] = [vaultWith({}), vaultWith({ "a.md": "old\n" })]
  const v = await open(server)
  const sync = (from: string, to: string) => execFileSync("cp", ["-u", "--preserve=timestamps", join(from, "a.md"), join(to, "a.md")])
  writeFileSync(join(server, "a.md"), "typed\n")
  sync(server, laptop)
  await v.append("a.md", "mine")
  sync(laptop, server)
  sync(server, laptop)
  const found = [server, laptop].map((dir) => readFileSync(join(dir, "a.md"), "utf8"))
  note("server and laptop", found)
  expect(found).toEqual(["typed\nmine\n", "typed\nmine\n"])
})

it("a change of the same size by a sync that brings an older time is noticed", async () => {
  const dir = vaultWith({ "a.md": "- q >> a\n" })
  const v = await open(dir, true)
  let missed = 0
  for (let i = 0; i < 15; i++) {
    await v.edit("a.md", () => `- q >> mine${String(i).padStart(2, "0")}\n`)
    const text = `- q >> sync${String(i).padStart(2, "0")}\n`
    writeFileSync(join(dir, ".sync"), text)
    const time = Date.now() / 1000 - (i % 3) * 0.22
    utimesSync(join(dir, ".sync"), time, time)
    renameSync(join(dir, ".sync"), join(dir, "a.md"))
    await vi.waitFor(() => expect(v.cards()[0].back).toBe(`sync${String(i).padStart(2, "0")}`), 2500).catch(() => missed++)
  }
  note("missed changes of the same size", missed)
  expect(missed).toBe(0)
})

it("a checkout of many notes is read, and others are answered meanwhile", async () => {
  const files = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`F${i % 30}/n${i}.md`, `# n${i}\n- old${i} >> a\n`]))
  const dir = vaultWith({ ...files, "z.md": "- z >> z ^g-zzzzzz\n" })
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=a", "-c", "user.email=a@b", ...args])
  git("init", "-q")
  writeFileSync(join(dir, ".gitignore"), ".fermate\n")
  git("add", "-A")
  git("commit", "-qm", "old")
  git("checkout", "-qb", "new")
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text.replace("old", "newer"))
  git("commit", "-qam", "new")
  git("checkout", "-q", "-")
  const v = await open(dir, true)
  const delay = monitorEventLoopDelay({ resolution: 5 })
  delay.enable()
  const start = performance.now()
  await once(spawn("git", ["-C", dir, "checkout", "-q", "new"]), "close")
  const out = performance.now()
  const grades: number[] = []
  let done = 0
  let read = 0
  while (!done && performance.now() - start < 40_000) {
    const before = performance.now()
    await v.grade("g-zzzzzz:f", 3)
    grades.push(Math.round(performance.now() - before))
    await sleep(50)
    read = v.cards().filter((c) => c.front.startsWith("newer")).length
    if (read === 3000) done = performance.now()
  }
  const { length } = v.cards()
  await v.sync()
  const synced = v.cards().filter((c) => c.front.startsWith("newer")).length
  note("checkout of 3000 notes", { seen: read, length, synced, git: Math.round(out - start), read: Math.round(done - out), loop: Math.round(delay.max / 1e6), slowestGrade: Math.max(...grades) })
  expect(done).toBeGreaterThan(0)
}, 120_000)

it("a rename goes through while other notes arrive one after the other", async () => {
  const names = Array.from({ length: 80 }, (_, i) => `n${i}.md`)
  const dir = vaultWith({ "Cell.md": "", ...Object.fromEntries(names.map((n) => [n, "[[Cell]]\n"])) })
  const v = await open(dir, true)
  const copy = spawn(process.execPath, ["-e", `const fs = require("fs"); const names = ${JSON.stringify(names)}
    const next = () => { const n = names.shift(); if (!n) return; fs.writeFileSync(n, "[[Cell]] newer\\n"); setTimeout(next, 50) }
    next(); console.log("runs")`], { cwd: dir, stdio: ["ignore", "pipe", "inherit"] })
  const end = once(copy, "close")
  await once(copy.stdout, "data")
  await sleep(300)
  const start = performance.now()
  const outcome = await v.rename("Cell.md", "Zelle.md").then((r) => `renamed, ${r.updated.length} notes`, (e) => `${(e as Error).name}: ${(e as Error).message}`)
  note("rename while notes arrive", { outcome, ms: Math.round(performance.now() - start) })
  await end
  expect(outcome).toMatch(/^renamed/)
})

it.each(["before", "after"])("a kill right %s the replacement leaves a whole note and nothing that stays", async (when) => {
  const dir = vaultWith({ "a.md": "old\n" })
  const script = `import fs from "node:fs"
    import { syncBuiltinESMExports } from "node:module"
    import { Vault } from ${JSON.stringify(join(import.meta.dirname, "../../core/src/node/vault.ts"))}
    const { renameSync: rename } = fs
    fs.renameSync = (from, to) => {
      if (${when === "after"}) rename(from, to)
      process.kill(process.pid, "SIGKILL")
    }
    syncBuiltinESMExports()
    const v = await Vault.open(process.argv[1])
    await v.append("a.md", "mine")`
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, dir], { stdio: "inherit" })
  await once(child, "close")
  const left = () => readdirSync(dir).filter((f) => f.endsWith(".tmp")).map((f) => [statSync(join(dir, f)).nlink, Math.round((Date.now() - statSync(join(dir, f)).mtimeMs) / 1000)])
  const text = readFileSync(join(dir, "a.md"), "utf8")
  const found = { text, left: left(), links: statSync(join(dir, "a.md")).nlink }
  const v = await open(dir)
  note(`killed ${when}`, { ...found, afterOpen: left() })
  expect(["old\n", "old\nmine\n"]).toContain(text)
  await v.append("a.md", "again")
  expect(readFileSync(join(dir, "a.md"), "utf8")).toBe(`${text}again\n`)
  const old = Date.now() / 1000 - 7200
  for (const f of readdirSync(dir)) if (f.endsWith(".tmp")) utimesSync(join(dir, f), old, old)
  await v.sync()
  expect(left()).toEqual([])
})

it("kills at any time leave a whole note with every line that was confirmed", async () => {
  const start = `${"- line >> text\n".repeat(400)}`
  const dir = vaultWith({ "a.md": start })
  const script = `import { Vault } from ${JSON.stringify(join(import.meta.dirname, "../../core/src/node/vault.ts"))}
    const v = await Vault.open(process.argv[1])
    for (let i = 0; ; i++) { await v.append("a.md", "n" + process.pid + "x" + i); process.stdout.write("n" + process.pid + "x" + i + "\\n") }`
  const confirmed: string[] = []
  for (let round = 0; round < 25; round++) {
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, dir], { stdio: ["ignore", "pipe", "inherit"] })
    let out = ""
    child.stdout.on("data", (d) => (out += d))
    await once(child.stdout, "data")
    await sleep(20 + Math.random() * 60)
    child.kill("SIGKILL")
    await once(child, "close")
    confirmed.push(...out.split("\n").slice(0, -1))
  }
  const text = readFileSync(join(dir, "a.md"), "utf8")
  const lines = new Set(text.split("\n"))
  const lost = confirmed.filter((l) => !lines.has(l))
  note("kills", { confirmed: confirmed.length, lost: lost.length, whole: text.startsWith(start), left: readdirSync(dir).filter((f) => f.endsWith(".tmp")).length })
  expect(lost).toEqual([])
  expect(text.startsWith(start)).toBe(true)
}, 120_000)

it("a note that is a link stays one with its rights when the old file gets its place back", async () => {
  const dir = vaultWith({ "real.md": "old\n" })
  symlinkSync("real.md", join(dir, "link.md"))
  fs.chmodSync(join(dir, "real.md"), 0o640)
  const v = await open(dir)
  const { renameSync: rename } = fs
  let saves = 0
  vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (!saves++) {
      const file = fs.openSync(join(dir, "real.md"), "w")
      setTimeout(() => (fs.writeSync(file, "typed\n"), fs.closeSync(file)), 50)
    }
    rename(from, to)
  })
  syncBuiltinESMExports()
  await v.append("link.md", "mine")
  const text = readFileSync(join(dir, "real.md"), "utf8")
  note("link", { text, isLink: fs.lstatSync(join(dir, "link.md")).isSymbolicLink(), mode: (statSync(join(dir, "real.md")).mode & 0o777).toString(8), files: readdirSync(dir) })
  expect(text).toBe("typed\nmine\n")
  expect(fs.lstatSync(join(dir, "link.md")).isSymbolicLink()).toBe(true)
  expect(statSync(join(dir, "real.md")).mode & 0o777).toBe(0o640)
  expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([])
})

it.each([0, 100])("a server gets over an own write that it takes for one of another program, disk %i ms ahead", async (ahead) => {
  const dir = vaultWith(OWN)
  await sleep(400)
  const v = await open(dir, true)
  if (ahead) diskAhead(ahead)
  const grade = () => v.grade(v.cards()[0].key, 3).then((r) => r.reps, (e) => (e as Error).message)
  const { key } = v.cards()[0]
  const tries = [await grade()]
  const start = performance.now()
  while (!v.cards()[0].blockId && performance.now() - start < 5000) await sleep(20)
  const healed = Math.round(performance.now() - start)
  if (tries[0] !== 1) tries.push(await v.grade(key, 3).then((r) => r.reps, (e) => (e as Error).message))
  note(`grade in a server, disk ${ahead} ms ahead`, { tries, healed, reviews: v.reviewEntries().length })
  expect(tries).toEqual([1])
})

it.each([0, 100])("a rename changes the link that was added right before, disk %i ms ahead", async (ahead) => {
  const dir = vaultWith({ "a.md": "# a\n", "Cell.md": "x\n" })
  await sleep(400)
  const v = await open(dir, true)
  if (ahead) diskAhead(ahead)
  await v.append("a.md", "[[Cell]]")
  await v.rename("Cell.md", "Zelle.md")
  const text = readFileSync(join(dir, "a.md"), "utf8")
  note(`link after a rename, disk ${ahead} ms ahead`, text)
  expect(text).toBe("# a\n[[Zelle]]\n")
})
