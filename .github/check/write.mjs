/* eslint-disable no-undef */
import { execSync, spawn } from "node:child_process"
import { closeSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs"
import { join } from "node:path"
import { Vault } from "../../packages/core/src/node/index.ts"
import { sleep, start, step, until } from "./lib.mjs"

const lines = (n, word) => Array.from({ length: n }, (_, i) => `- ${word} ${i} >> answer ${i}\n`).join("")
const ob = await start({ root: process.argv[2], notes: { "Small.md": lines(3, "Small"), "Big.md": lines(60_000, "Big"), "Open.md": lines(3, "Open"), "Grade.md": lines(3, "Grade") } })
const { run, read, put, at } = ob

await step("how Obsidian writes a note (strace)", async () => {
  const pids = execSync("pgrep -f squashfs-root/obsidian").toString().trim().split("\n")
  const trace = spawn("sudo", ["strace", "-f", "-r", "-y", "-s", "12", "-o", "/tmp/trace", "-e", "trace=openat,write,pwrite64,ftruncate,rename,renameat,renameat2,unlink,fsync,fdatasync", ...pids.flatMap((p) => ["-p", p])], { stdio: "ignore" })
  await sleep(2500)
  await run(`await app.vault.process(file("Small.md"), (s) => s + "- more >> text\\n")`)
  await run(`await app.vault.process(file("Big.md"), (s) => s + "- more >> text\\n")`)
  await ob.open("Open.md")
  await sleep(300)
  await run(`app.workspace.activeLeaf.view.editor.replaceRange("typed ", { line: 1, ch: 2 }); await plugin.saveNotes()`)
  await run(`await plugin.grade(plugin.cards.find((c) => c.path === "Grade.md"), 3, 1)`)
  await sleep(500)
  execSync("sudo pkill strace || true")
  await sleep(300)
  return execSync("sudo cat /tmp/trace").toString().split("\n").filter((l) => /Notes\/(\w+\.md|\.fermate)/.test(l)).slice(0, 80).join("\n")
})

/** Reads the size without a break and notes for how long the note is shorter than before and after. */
const POLL = `
const { statSync } = require("node:fs"); const [path, ms] = process.argv.slice(1); const end = performance.now() + Number(ms)
let full = statSync(path).size, since = 0; const gaps = []
while (performance.now() < end) { const s = statSync(path).size; if (s < full * 0.9) since ||= performance.now(); else { if (since) gaps.push(performance.now() - since); since = 0; full = s } }
gaps.sort((a, b) => a - b); const q = (x) => gaps.length ? gaps[Math.floor(x * (gaps.length - 1))].toFixed(2) : "-"
console.log(JSON.stringify({ seen: gaps.length, median: q(0.5), p95: q(0.95), max: q(1) }))`
const gaps = async (path, ms, busy) => {
  const p = spawn(process.execPath, ["-e", POLL, at(path), String(ms)], { stdio: ["ignore", "pipe", "inherit"] })
  let out = ""
  p.stdout.on("data", (d) => (out += d))
  const done = new Promise((r) => p.on("close", r))
  const saves = await run(`
    const end = performance.now() + ${ms - 300}; let n = 0
    const timer = ${busy} && setInterval(() => { const t = performance.now(); while (performance.now() - t < ${busy}); }, 1)
    while (performance.now() < end) { await app.vault.process(file(${JSON.stringify(path)}), (s) => s.endsWith("x\\n") ? s.slice(0, -2) : s + "x\\n"); n++ }
    clearInterval(timer); return n`)
  await done
  return { saves, "ms in which the note is empty or short": JSON.parse(out) }
}
await step("gap, small note", () => gaps("Small.md", 4000, 0))
await step("gap, note of 1.5 MB", () => gaps("Big.md", 4000, 0))
await step("gap, small note, window busy in pieces of 30 ms", () => gaps("Small.md", 4000, 30))

const base = Array.from({ length: 200 }, (_, i) => `Line ${i} of the inbox.\n`).join("")
async function race(name, busy, rounds, act, isAlive) {
  put("Inbox.md", base)
  const fermate = await Vault.open(ob.vault, { watch: true })
  const out = { rounds, "text gone": 0, "line of Obsidian gone": 0, "line of Fermate gone": 0, refused: 0 }
  let example
  try {
    await until("the note in Obsidian", () => run(`return !!file("Inbox.md")`))
    await run(`window.busy = ${busy} && setInterval(() => { const t = performance.now(); while (performance.now() - t < ${busy}); }, 1)`)
    for (let i = 0; i < rounds; i++) {
      const own = run(`await app.vault.process(file("Inbox.md"), (s) => s + "obsidian ${i}.\\n")`)
      await sleep(Math.random() * (busy ? 40 : 6))
      const failed = await act(fermate, i).then(() => false, () => true)
      await own
      await sleep(5)
      const text = read("Inbox.md")
      if (failed) out.refused++
      const lost = !text.startsWith(isAlive ?? base.slice(0, 200))
      if (lost) { out["text gone"]++; example ??= text.slice(0, 200) }
      if (!text.includes(`obsidian ${i}.`)) out["line of Obsidian gone"]++
      if (!failed && !text.includes(`web ${i}.`)) out["line of Fermate gone"]++
      if (lost) { put("Inbox.md", base); await sleep(150) }
    }
    await run(`clearInterval(window.busy)`)
    return { name, ...out, example }
  } finally {
    await fermate.close()
  }
}
const append = (f, i) => f.append("Inbox.md", `web ${i}.`)
await step("Fermate appends to a note while Obsidian saves it", () => race("append", 0, 300, append))
await step("the same, window busy in pieces of 30 ms", () => race("append, busy", 30, 150, append))

await step("why Fermate refuses 40 cards", async () => {
  put("Race.md", lines(80, "Race"))
  const fermate = await Vault.open(ob.vault, { watch: true })
  try {
    await until("the cards in both", async () => (await run(`await plugin.refresh(); return plugin.cards.filter((c) => c.path === "Race.md").length`)) === 80)
    const keys = fermate.cards().filter((c) => c.path === "Race.md").map((c) => c.key)
    const own = run(`for (const c of plugin.cards.filter((c) => c.path === "Race.md").slice(40)) await plugin.grade(c, 3, 1).catch(() => {})`)
    const seen = []
    const t0 = performance.now()
    let ok = 0
    for (const key of keys.slice(0, 40)) {
      await fermate.grade(key, 3).then(() => ok++, (e) => {
        const f = fermate.files().find((x) => x.path === "Race.md")
        if (seen.length < 4) seen.push({ ms: Math.round(performance.now() - t0), error: e.message, "size in the index": f?.size, "cards in the index": f?.cards, "size on the disk": readFileSync(at("Race.md")).length })
      })
    }
    const back = performance.now()
    await until("the cards in Fermate", () => fermate.cardByKey(keys[39]), 20_000)
    const after = Math.round(performance.now() - back)
    await own
    await sleep(600)
    let again = 0
    for (const key of keys.slice(0, 40)) await fermate.grade(key, 3, { reps: 0 }).then(() => again++, () => {})
    const text = read("Race.md")
    return { ok, seen, "ms until the index has the cards again": after, "graded at a second try": again, lines: text.split("\n").length - 1 }
  } finally {
    await fermate.close()
  }
})
void [closeSync, openSync, writeFileSync, writeSync, join]
ob.kill()
process.exit(0)
