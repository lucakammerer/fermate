import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import fs, { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { monitorEventLoopDelay } from "node:perf_hooks"
import { DatabaseSync } from "node:sqlite"
import { Vault } from "@fermate/core/node"
import { afterEach, expect, it, vi } from "vitest"

const cleanup: (() => unknown)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  syncBuiltinESMExports()
  for (const f of cleanup.splice(0).reverse()) await f()
})

const HERE = join(import.meta.dirname, "../../..")
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const note = (what: string, value: unknown) => console.log(`PROBE ${what}: ${JSON.stringify(value)}`)
const outcome = (run: Promise<unknown>) => run.then(() => "ok", (e) => `${(e as Error).name}: ${(e as Error).message}`)
const tally = (all: string[]) => all.reduce<Record<string, number>>((n, x) => ({ ...n, [x]: (n[x] ?? 0) + 1 }), {})
async function timed<T>(run: () => Promise<T>): Promise<[T, number]> {
  const start = performance.now()
  return [await run(), Math.round(performance.now() - start)]
}

function vaultWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "fermate-again-"))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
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

function withoutTimes() {
  vi.spyOn(fs, "futimesSync").mockImplementation(() => {
    throw Object.assign(new Error("EPERM"), { code: "EPERM" })
  })
  syncBuiltinESMExports()
}

/** Another program with the core of the checkout in `from`. */
function program(script: string, args: string[], from = HERE): { child: ChildProcess; lines: string[] } {
  const core = JSON.stringify(join(from, "packages/core/src/node/vault.ts"))
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `import fs from "node:fs"\nimport { Vault } from ${core}\nconst sleep = (ms) => new Promise((r) => setTimeout(r, ms))\n${script}`, ...args], { cwd: from, stdio: ["ignore", "pipe", "inherit"] })
  cleanup.push(() => child.kill("SIGKILL"))
  const lines: string[] = []
  let rest = ""
  child.stdout!.on("data", (d) => {
    const all = (rest + d).split("\n")
    rest = all.pop()!
    lines.push(...all)
  })
  return { child, lines }
}

it.each(["deleted", "older", "damaged"])("own writes go on at once and nothing of others is lost with an index that is %s", async (how) => {
  const dir = vaultWith({ "a.md": "- q >> a\n", "b.md": "# b\n", "c.md": "# c\n" })
  await sleep(300)
  const v = await open(dir)
  withoutTimes()
  const index = join(dir, ".fermate/index.db")
  await v.append("b.md", "one")
  copyFileSync(index, join(dir, ".old"))
  await v.append("b.md", "two")
  if (how === "deleted") rmSync(index)
  else if (how === "older") renameSync(join(dir, ".old"), index)
  else writeFileSync(index, "damaged".repeat(3000))
  const file = fs.openSync(join(dir, "c.md"), "w")
  fs.writeSync(file, "# c\n")
  setTimeout(() => (fs.writeSync(file, "typed\n"), fs.closeSync(file)), 120)
  const steps = []
  for (const run of [() => v.append("b.md", "three"), () => v.append("c.md", "mine"), () => v.grade(v.cards()[0].key, 3), () => v.append("b.md", "four")]) steps.push(await timed(() => outcome(run())))
  const [b, c] = ["b.md", "c.md"].map((f) => readFileSync(join(dir, f), "utf8"))
  note(`index ${how}`, { steps, b, c, cards: v.cards().map((x) => !!x.blockId) })
  expect([b, c]).toEqual(["# b\none\ntwo\nthree\nfour\n", "# c\ntyped\nmine\n"])
  expect(steps.map(([s]) => s)).toEqual(["ok", "ok", "ok", "ok"])
})

it.each([true, false])("a save whose first half is the last version of Fermate is never taken for that one, times can be set: %s", async (times) => {
  const dir = vaultWith({ "a.md": "# a\n" })
  const v = await open(dir)
  if (!times) withoutTimes()
  const editor = spawn(process.execPath, ["-e", `const fs = require("fs"); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    (async () => { for (let i = 0; i < 500; i++) {
      const text = fs.readFileSync("a.md", "utf8")
      const file = fs.openSync("a.md", "w")
      fs.writeSync(file, text)
      await sleep(Math.random() * 120)
      fs.writeSync(file, "E" + i + "\\n"); fs.closeSync(file)
      await sleep(Math.random() * 150)
    } })()`], { cwd: dir, stdio: "inherit" })
  let done = false
  void once(editor, "close").then(() => (done = true))
  const results: string[] = []
  let n = 0
  while (!done) {
    results.push(await outcome(v.append("a.md", `F${n++}`)))
    await sleep(Math.random() * 60)
  }
  const lines = new Set(readFileSync(join(dir, "a.md"), "utf8").split("\n"))
  const lost = Array.from({ length: 500 }, (_, i) => `E${i}`).filter((l) => !lines.has(l))
  note(`halves like the own version, times ${times}`, { appends: tally(results), lostSaves: lost.length, lost: lost.slice(0, 10) })
  expect(lost).toEqual([])
}, 180_000)

it("cards stay while a second program starts in the middle of a save", async () => {
  const text = Array.from({ length: 20 }, (_, i) => `- q${i} >> a${i} ^id${i}\n`)
  const dir = vaultWith({ "a.md": text.join(""), "z.md": "- z >> z ^zzz\n" })
  const v = await open(dir, true)
  const file = fs.openSync(join(dir, "a.md"), "w")
  fs.writeSync(file, text.slice(0, 5).join(""))
  setTimeout(() => (fs.writeSync(file, text.slice(5).join("")), fs.closeSync(file)), 150)
  await sleep(20)
  const second = await open(dir)
  const seen: number[] = []
  const inSecond = [second.cards().length]
  for (let i = 0; i < 12; i++) {
    // An own change reads the cards again.
    await v.append("z.md", "more")
    seen.push(v.cards().length)
    await sleep(100)
  }
  await second.sync()
  inSecond.push(second.cards().length)
  note("cards in the second program, at first and after a sync", inSecond)
  note("cards while a second program starts", seen)
  expect(seen.at(-1)).toBe(21)
  expect(Math.min(...seen)).toBe(21)
})

it("an older version of Fermate on the same folder", async () => {
  if (!process.env.OLD) return
  const files = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`n${i}.md`, `# n${i}\n- old${i} >> a\n`]))
  const dir = vaultWith({ ...files, "old.md": "", "new.md": "", "typed.md": "" })
  const { child, lines } = program(`const v = await Vault.open(process.argv[1], { watch: true })
    for (let i = 0; i < 60; i++) { const start = performance.now(); const r = await v.append("old.md", "O" + i).then(() => "ok", (e) => e.message); console.log(JSON.stringify([r, Math.round(performance.now() - start)])); await sleep(50) }
    await v.close()`, [dir], process.env.OLD)
  while (!lines.length) await sleep(20)
  const v = await open(dir, true)
  const [results, times]: [string[], number[]] = [[], []]
  let done = false
  void once(child, "close").then(() => (done = true))
  let n = 0
  while (!done) {
    fs.appendFileSync(join(dir, "typed.md"), `t${n}\n`)
    for (const run of [() => v.append("new.md", `N${n}`), () => v.append("typed.md", `m${n}`), () => v.grade(v.cards().find((c) => !c.blockId)!.key, 3)]) {
      const [r, ms] = await timed(() => outcome(run()))
      results.push(r)
      times.push(ms)
    }
    n++
    await sleep(30)
  }
  const old = lines.map((l) => JSON.parse(l) as [string, number])
  const count = (f: string, start: string) => readFileSync(join(dir, f), "utf8").split("\n").filter((l) => l.startsWith(start)).length
  note("with an older version", { new: tally(results), old: tally(old.map(([r]) => r)), slowestNew: Math.max(...times), slowestOld: Math.max(...old.map(([, ms]) => ms)), rounds: n, lines: [count("old.md", "O"), count("new.md", "N"), count("typed.md", "t"), count("typed.md", "m")] })
  await v.sync()
  expect(v.cards().length).toBe(300)
  expect(Object.keys(tally(results))).toEqual(["ok"])
  expect(Object.keys(tally(old.map(([r]) => r)))).toEqual(["ok"])
}, 180_000)

/** `write(names, pause)` in another process, one after the other. */
function arrive(dir: string, names: string[], pause: number, text = "[[Cell]] newer\\n") {
  return spawn(process.execPath, ["-e", `const fs = require("fs"); const names = ${JSON.stringify(names)}
    const next = () => { const n = names.shift(); if (!n) return; fs.writeFileSync(n, "${text}"); setTimeout(next, ${pause}) }
    next()`], { cwd: dir, stdio: "inherit" })
}

it("a rename and reviews while linking notes arrive for more than a minute", async () => {
  const names = Array.from({ length: 700 }, (_, i) => `n${String(i).padStart(4, "0")}.md`)
  const dir = vaultWith({ "Cell.md": "", "z.md": "- z >> z ^zzz\n- y >> y ^yyy\n", ...Object.fromEntries(names.map((n) => [n, "[[Cell]]\n"])) })
  const v = await open(dir, true)
  const { lines } = program(`const v = await Vault.open(process.argv[1]); console.log("ready"); await sleep(1500)
    const start = performance.now()
    const r = await v.grade("zzz:f", 3).then(() => "ok", (e) => e.message)
    console.log(JSON.stringify([r, Math.round(performance.now() - start)]))`, [dir])
  while (!lines.length) await sleep(20)
  const delay = monitorEventLoopDelay({ resolution: 5 })
  delay.enable()
  const copy = arrive(dir, names, 100)
  await sleep(500)
  const renamed = timed(() => outcome(v.rename("Cell.md", "Zelle.md")))
  const graded = timed(() => outcome(v.grade("yyy:f", 3)))
  const arrived = timed(() => once(copy, "close"))
  const [rename, sameServer, all] = await Promise.all([renamed, graded, arrived])
  while (lines.length < 2) await sleep(50)
  note("rename during a long arrival", { rename, sameServer, otherProgram: lines[1], arrival: all[1], loop: Math.round(delay.max / 1e6) })
  expect(rename[0]).toBe("ok")
  expect(sameServer[0]).toBe("ok")
  expect(lines[1]).toContain("ok")
}, 200_000)

it("answers while a rename of a note with many links meets a second batch", async () => {
  const names = Array.from({ length: 1000 }, (_, i) => `n${String(i).padStart(4, "0")}.md`)
  const dir = vaultWith({ "Cell.md": "", ...Object.fromEntries(names.map((n) => [n, "[[Cell]]\n"])) })
  const v = await open(dir, true)
  const renamed = timed(() => outcome(v.rename("Cell.md", "Zelle.md")))
  const { child } = { child: arrive(dir, names.slice(30, 330), 15) }
  const delay = monitorEventLoopDelay({ resolution: 5 })
  delay.enable()
  const rename = await renamed
  note("rename that meets a second batch", { rename, loop: Math.round(delay.max / 1e6) })
  if (child.exitCode === null) await once(child, "close")
  await sleep(1500)
  await v.sync()
  const texts = names.map((n) => readFileSync(join(dir, n), "utf8"))
  note("links after it", tally(texts))
  expect(rename[0]).toBe("ok")
}, 120_000)

it("reviews, edits and a rename while a checkout of 3000 linking notes arrives", async () => {
  const files = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`F${i % 30}/n${i}.md`, `# n${i}\n${i % 10 ? "" : "[[Cell]]\n"}- old${i} >> a\n`]))
  const dir = vaultWith({ ...files, "Cell.md": "", "log.md": "", "z.md": "- z >> z ^zzz\n" })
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
  const checkout = once(spawn("git", ["-C", dir, "checkout", "-q", "new"]), "close")
  await sleep(100)
  const renamed = timed(() => outcome(v.rename("Cell.md", "Zelle.md")))
  const steps: [string, number][] = []
  let read = 0
  while (read < 3000 && performance.now() - start < 60_000) {
    steps.push(await timed(() => outcome(v.grade("zzz:f", 3))), await timed(() => outcome(v.append("log.md", `l${steps.length}`))))
    await sleep(50)
    read = v.cards().filter((c) => c.front.startsWith("newer")).length
  }
  const all = Math.round(performance.now() - start)
  await checkout
  const rename = await renamed
  await v.sync()
  const texts = Object.keys(files).map((n) => readFileSync(join(dir, n), "utf8"))
  const found = { rename, steps: tally(steps.map(([s]) => s)), slowest: Math.max(...steps.map(([, ms]) => ms)), read, all, loop: Math.round(delay.max / 1e6), newer: texts.filter((t) => t.includes("newer")).length, newLinks: texts.filter((t) => t.includes("[[Zelle]]")).length, oldLinks: texts.filter((t) => t.includes("[[Cell]]")).length, logged: readFileSync(join(dir, "log.md"), "utf8").split("\n").length - 1, reviews: v.reviewEntries().length }
  note("work during a checkout", found)
  expect(found).toMatchObject({ steps: { ok: steps.length }, read: 3000, newer: 3000, logged: steps.length / 2, reviews: steps.length / 2 })
}, 150_000)

/** The server of Rust, or another process with this core, at the same time as this vault. */
it.each(["rust", "typescript"])("two programs, the other one in %s, take each other's versions as whole", async (other) => {
  const server = process.env.RUST_SERVER
  if (other === "rust" && !server) return
  const dir = vaultWith({ "a.md": "# a\n", "b.md": "- one >> two\n- three >> four\n", "Cell.md": "" })
  await sleep(300)
  const v = await open(dir, true)
  if (!server) withoutTimes()
  let append: (path: string, markdown: string) => Promise<unknown>
  if (other === "rust") {
    const child = spawn(server!, { env: { ...process.env, FERMATE_VAULT: dir, PORT: "4999" }, stdio: "inherit" })
    cleanup.push(() => child.kill("SIGKILL"))
    const post = async (path: string, body: unknown) => {
      const r = await fetch(`http://127.0.0.1:4999${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
      return r.json()
    }
    await vi.waitFor(async () => expect((await fetch("http://127.0.0.1:4999/api/health")).ok).toBe(true), { timeout: 10_000, interval: 50 })
    append = (path, markdown) => post("/api/append", { path, markdown })
  } else {
    const second = await open(dir, true)
    append = (path, markdown) => second.append(path, markdown)
  }
  const results: string[] = []
  const times: number[] = []
  const own: unknown[] = []
  const after = process.env.STATE !== "before"
  for (let i = 0; i < 25; i++) {
    for (const [who, run] of [["other", () => append("a.md", `R${i}`)], ["this", () => v.append("a.md", `T${i}`)]] as const) {
      const [r, ms] = await timed(() => outcome(run()))
      results.push(r)
      times.push(ms)
      if (!after || i > 2) continue
      const db = new DatabaseSync(join(dir, ".fermate/index.db"), { readOnly: true })
      const row = db.prepare("SELECT mtime, own FROM files WHERE path = 'a.md'").get() as { mtime: number; own: number }
      db.close()
      own.push([who, row.own, row.mtime - statSync(join(dir, "a.md")).mtimeMs])
    }
  }
  const lines = readFileSync(join(dir, "a.md"), "utf8").trim().split("\n")
  note("indexes", readdirSync(join(dir, ".fermate")).filter((f) => f.startsWith("index")))
  await append("a.md", "[[Cell]]")
  const renamed = await timed(() => outcome(v.rename("Cell.md", "Zelle.md")))
  const grades = [await outcome(v.grade(v.cards()[0].key, 3)), await outcome(v.grade(v.cards()[1].key, 3))]
  const link = readFileSync(join(dir, "a.md"), "utf8").includes("[[Zelle]]")
  times.sort((a, b) => a - b)
  note(`this vault and one in ${other}`, { results: tally(results), lines: lines.length, median: times[25], slowest: times.at(-1), own, renamed, grades, link })
  expect(lines).toHaveLength(51)
  expect([tally(results), renamed[0], ...grades, link]).toEqual([{ ok: 50 }, "ok", "ok", "ok", true])
  expect(times[25]).toBeLessThan(150)
}, 60_000)

it("changes of others show up once each program is done, in random order", async () => {
  const dir = vaultWith(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`n${i}.md`, `- start >> x${i}\n`])))
  const v = await open(dir, true)
  const editor = spawn(process.execPath, ["-e", `const fs = require("fs"); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const one = async (n) => { for (let i = 0; i < 25; i++) {
      const [name, text, kind] = ["n" + n + ".md", "- round" + i + " >> x" + n + "\\n", Math.floor(Math.random() * 4)]
      if (kind === 0) { fs.writeFileSync(".t" + n, text); fs.renameSync(".t" + n, name) }
      else if (kind === 1) { fs.rmSync(name, { force: true }); await sleep(Math.random() * 130); fs.writeFileSync(name, text) }
      else { const f = fs.openSync(name, "w"); await sleep(Math.random() * 100); fs.writeSync(f, text.slice(0, 5)); await sleep(Math.random() * 100); fs.writeSync(f, text.slice(5)); fs.closeSync(f) }
      await sleep(Math.random() * 300)
    } }
    Promise.all(Array.from({ length: 40 }, (_, n) => one(n)))`], { cwd: dir, stdio: "inherit" })
  await once(editor, "close")
  await sleep(2500)
  const stale = v.cards().filter((c) => c.front !== "round24").map((c) => [c.path, c.front])
  note("notes that are not up to date", { cards: v.cards().length, stale })
  expect(v.cards()).toHaveLength(40)
  expect(stale).toEqual([])
}, 60_000)

it("a checkout of 10000 notes is read", async () => {
  const files = Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`F${i % 50}/n${i}.md`, `# n${i}\n- old${i} >> a\n`]))
  const dir = vaultWith(files)
  const v = await open(dir, true)
  const delay = monitorEventLoopDelay({ resolution: 5 })
  const start = performance.now()
  const child = spawn(process.execPath, ["-e", `const fs = require("fs"); for (let i = 0; i < 10000; i++) fs.writeFileSync("F" + (i % 50) + "/n" + i + ".md", "# n" + i + "\\n- newer" + i + " >> a\\n")`], { cwd: dir, stdio: "inherit" })
  delay.enable()
  await once(child, "close")
  const written = Math.round(performance.now() - start)
  let read = 0
  while (read < 10_000 && performance.now() - start < 90_000) {
    await sleep(500)
    read = v.cards().filter((c) => c.front.startsWith("newer")).length
  }
  note("10000 notes", { written, read, ms: Math.round(performance.now() - start), loop: Math.round(delay.max / 1e6) })
  expect(read).toBe(10_000)
}, 150_000)

it("a renamed note is changed at once where no time can be set", async () => {
  const dir = vaultWith({ "a.md": "# a\n- q >> x\n", "b.md": "[[a]]\n" })
  await sleep(300)
  const v = await open(dir)
  withoutTimes()
  await v.append("a.md", "one")
  const steps = [await timed(() => outcome(v.rename("a.md", "c.md"))), await timed(() => outcome(v.append("c.md", "two"))), await timed(() => outcome(v.grade(v.cards()[0].key, 3)))]
  note("renamed note", { steps, text: readFileSync(join(dir, "c.md"), "utf8") })
  expect(steps.map(([s]) => s)).toEqual(["ok", "ok", "ok"])
})

it("a server answers while a rename goes on behind a sync that writes the linking notes in the same order", async () => {
  const names = Array.from({ length: 1000 }, (_, i) => `n${String(i).padStart(4, "0")}.md`)
  const dir = vaultWith({ "Cell.md": "", ...Object.fromEntries(names.map((n) => [n, "[[Cell]]\n"])) })
  const v = await open(dir, true)
  let [last, silent] = [performance.now(), 0]
  const beat = setInterval(() => {
    silent = Math.max(silent, performance.now() - last)
    last = performance.now()
  }, 10)
  cleanup.push(() => clearInterval(beat))
  const copy = arrive(dir, names, 40)
  while (!readFileSync(join(dir, names[1]), "utf8").includes("newer")) await sleep(5)
  // The pause that a sync makes at times.
  copy.kill("SIGSTOP")
  await sleep(260)
  const renamed = timed(() => outcome(v.rename("Cell.md", "Zelle.md")))
  setTimeout(() => copy.kill("SIGCONT"), 0)
  copy.kill("SIGCONT")
  const rename = await renamed
  await sleep(100)
  note("server during a rename behind a sync", { rename, silent: Math.round(silent) })
  copy.kill("SIGKILL")
  expect(silent).toBeLessThan(3000)
}, 120_000)

it("the time of a note while another program of this computer writes it in parts", async () => {
  const dir = vaultWith({ "a.md": "old\n" })
  const file = fs.openSync(join(dir, "a.md"), "w")
  const start = Date.now()
  const seen: number[][] = []
  for (let i = 0; i < 8; i++) {
    fs.writeSync(file, `part ${i}\n`)
    await sleep(100)
    const st = statSync(join(dir, "a.md"))
    seen.push([Date.now() - start, st.size, Math.round(st.mtimeMs - start)])
  }
  fs.closeSync(file)
  const st = statSync(join(dir, "a.md"))
  note("time, size and time of the file, and at the end", [...seen, [Date.now() - start, st.size, Math.round(st.mtimeMs - start)]])
})

it.each([[1, 120], [4, 120], [8, 60]])("no save of another program is lost that comes in %i more parts with a pause of up to %i ms", async (parts, pause) => {
  const dir = vaultWith({ "a.md": "# a\n" })
  const v = await open(dir)
  const editor = spawn(process.execPath, ["-e", `const fs = require("fs"); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    (async () => { for (let i = 0; i < 40; i++) {
      const text = fs.readFileSync("a.md", "utf8")
      const file = fs.openSync("a.md", "w")
      fs.writeSync(file, text)
      for (let part = 0; part < ${parts}; part++) { await sleep(${pause} * (0.5 + Math.random() / 2)); fs.writeSync(file, "E" + i + "p" + part + "\\n") }
      fs.closeSync(file)
      await sleep(450)
    } })()`], { cwd: dir, stdio: "inherit" })
  let done = false
  void once(editor, "close").then(() => (done = true))
  const results: string[] = []
  let n = 0
  while (!done) {
    results.push(await outcome(v.append("a.md", `F${n++}`)))
    await sleep(Math.random() * 150)
  }
  const lines = new Set(readFileSync(join(dir, "a.md"), "utf8").split("\n"))
  const lost = Array.from({ length: 40 * parts }, (_, i) => `E${Math.floor(i / parts)}p${i % parts}`).filter((l) => !lines.has(l))
  note(`saves in ${parts} more parts`, { appends: tally(results), saves: 40, lostSaves: new Set(lost.map((l) => l.split("p")[0])).size, lostParts: lost.length })
  expect(lost).toEqual([])
}, 90_000)

it("silence of a server when a sync begins right after a rename has changed the first link", async () => {
  const names = Array.from({ length: 1000 }, (_, i) => `n${String(i).padStart(4, "0")}.md`)
  const dir = vaultWith({ "Cell.md": "", ...Object.fromEntries(names.map((n) => [n, "[[Cell]]\n"])) })
  const v = await open(dir, true)
  let [last, silent] = [performance.now(), 0]
  const beat = setInterval(() => {
    silent = Math.max(silent, performance.now() - last)
    last = performance.now()
  }, 10)
  cleanup.push(() => clearInterval(beat))
  const copy = spawn(process.execPath, ["-e", `const fs = require("fs"); const names = ${JSON.stringify(names.slice(1, 700))}
    console.log("ready")
    while (!fs.existsSync(".go")) {}
    const write = () => fs.writeFileSync(names.shift(), "[[Cell]] newer\\n")
    for (let i = 0; i < 300; i++) write()
    const next = () => { if (!names.length) return; write(); setTimeout(next, 40) }
    next()`], { cwd: dir, stdio: ["ignore", "pipe", "inherit"] })
  await once(copy.stdout, "data")
  const { renameSync: rename } = fs
  vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (!fs.existsSync(join(dir, ".go"))) {
      writeFileSync(join(dir, ".go"), "")
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40)
    }
    rename(from, to)
  })
  syncBuiltinESMExports()
  const renamed = await timed(() => outcome(v.rename("Cell.md", "Zelle.md")))
  await sleep(100)
  note("silence of a server", { renamed, silent: Math.round(silent) })
  expect(silent).toBeLessThan(3000)
}, 120_000)

it.each(["r", "a", "r+"])("a note can be changed that another program has open and leaves alone, mode %s", async (mode) => {
  const dir = vaultWith({ "a.md": "- q >> a\n" })
  await sleep(1500)
  const v = await open(dir)
  const holder = spawn(process.execPath, ["-e", `const fs = require("fs"); const f = fs.openSync("a.md", ${JSON.stringify(mode)}); if (${mode === "r"}) fs.readFileSync(f); console.log("open"); setTimeout(() => {}, 60000)`], { cwd: dir, stdio: ["ignore", "pipe", "inherit"] })
  cleanup.push(() => holder.kill("SIGKILL"))
  await once(holder.stdout, "data")
  const steps = [await outcome(v.append("a.md", "one")), await outcome(v.grade(v.cards()[0].key, 3)), await outcome(v.append("a.md", "two"))]
  await sleep(1500)
  steps.push(await outcome(v.append("a.md", "three")))
  const server = process.env.RUST_SERVER
  if (server) {
    const child = spawn(server, { env: { ...process.env, FERMATE_VAULT: dir, PORT: "4998" }, stdio: "inherit" })
    cleanup.push(() => child.kill("SIGKILL"))
    await vi.waitFor(async () => expect((await fetch("http://127.0.0.1:4998/api/health")).ok).toBe(true), { timeout: 10_000, interval: 50 })
    const r = await fetch("http://127.0.0.1:4998/api/append", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "a.md", markdown: "rust" }) })
    steps.push(`rust ${r.status} ${(await r.text()).slice(0, 120)}`)
  }
  holder.kill("SIGKILL")
  await once(holder, "close")
  steps.push(await outcome(v.append("a.md", "after")))
  note(`open elsewhere, mode ${mode}`, { steps, text: execFileSync("cat", [join(dir, "a.md")], { encoding: "utf8" }), files: readdirSync(dir) })
  expect(steps.filter((s) => s !== "ok" && !s.startsWith("rust 200"))).toEqual([])
}, 60_000)
