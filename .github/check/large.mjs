/* eslint-disable no-undef */
import { spawn } from "node:child_process"
import { sleep, start, step, until } from "./lib.mjs"

const [root, plugin, reviews = "0"] = process.argv.slice(2)
const notes = {}
for (let i = 0; i < 10_000; i++) {
  const id = (k) => (i < 5000 ? ` ^g-${(i * 3 + k).toString(36).padStart(6, "0")}` : "")
  notes[`Folder ${i % 100}/Note ${i}.md`] = `# Note ${i}\n\n${"Some words about the topic of this note, as they stand there. ".repeat(20)}\n\n- Question ${i} >> an answer${id(0)}\n- Term ${i} ;; what it means${id(1)}\n- The {{word ${i}}} is hidden${id(2)}\n`
}
if (+reviews) notes[".fermate/reviews.jsonl"] = Array.from({ length: +reviews }, (_, i) => `${JSON.stringify({ id: `r${i}`, key: `g-${(i % 15_000).toString(36).padStart(6, "0")}:f`, rating: 3, ts: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(), ms: 4000, src: "web" })}\n`).join("")
const t = Date.now()
const ob = await start({ root, plugin: plugin || undefined, notes })
const { run, press, modal, logged } = ob
await until("the cards", () => run(`return plugin.cards.length >= 30000`), 240_000)
console.log(`start until all cards are there: ${Date.now() - t} ms`)
await sleep(3000)
await step("refresh", () => run(`const t = []; for (let i = 0; i < 4; i++) { const s = performance.now(); await plugin.refresh(); t.push(Math.round(performance.now() - s)) } return { ms: t, heapMB: Math.round(performance.memory.usedJSHeapSize / 1e6), entries: plugin.entries.length, cards: plugin.cards.length }`))
await step("longest time the window stands still during a refresh", () => run(`let last = performance.now(), max = 0; const i = setInterval(() => { const n = performance.now(); max = Math.max(max, n - last); last = n }, 1); await plugin.refresh(); await new Promise((r) => setTimeout(r, 50)); clearInterval(i); return Math.round(max) + " ms"`))
await step("the look every minute, without anything new", () => run(`if (!plugin.poll) return "only render"; const t = []; for (let i = 0; i < 5; i++) { const s = performance.now(); await plugin.poll(); t.push(+(performance.now() - s).toFixed(1)) } return t`))
await step("memory after 30 more refreshes", () => run(`const a = performance.memory.usedJSHeapSize; for (let i = 0; i < 30; i++) await plugin.refresh(); await new Promise((r) => setTimeout(r, 3000)); return [Math.round(a / 1e6), Math.round(performance.memory.usedJSHeapSize / 1e6)]`))
await step("from the command to the first card", async () => {
  const s = Date.now()
  await run(`app.commands.executeCommandById("fermate:review")`)
  await until("a card", async () => /Show answer/.test(await modal()), 60_000)
  return `${Date.now() - s} ms`
})
await step("from a grade to the next card", async () => {
  const out = []
  for (let i = 0; i < 6; i++) {
    await until("a question", async () => /Show answer/.test(await modal()), 60_000)
    const text = await modal()
    await press(" ")
    await until("the answer", async () => /Easy/.test(await modal()), 60_000)
    await sleep(500)
    const s = Date.now()
    await press("4")
    await until("the next", async () => /Show answer/.test(await modal()) && (await modal()) !== text, 60_000)
    out.push(Date.now() - s)
    await sleep(i % 2 ? 1500 : 0)
  }
  return { ms: out }
})
await step("8 cards at a calm pace: Space, 0.5 s, 4, 0.5 s", async () => {
  await sleep(5000)
  const before = logged().length
  for (let i = 0; i < 8; i++) {
    await press(" ")
    await sleep(500)
    await press("4")
    await sleep(500)
  }
  await sleep(12_000)
  return `${logged().length - before} of 8 counted, shows ${(await modal()).replace(/\n+/g, " / ").slice(0, 150)}`
}, ob)
await step("for how long a note is empty while Obsidian saves it and the plugin reads all notes", async () => {
  const path = "Folder 1/Note 1.md"
  const code = `const { statSync } = require("node:fs"); const p = process.argv[1]; const end = performance.now() + 25000; let since = 0; const g = []; while (performance.now() < end) { const s = statSync(p).size; if (!s) since ||= performance.now(); else { if (since) g.push(performance.now() - since); since = 0 } } g.sort((a, b) => a - b); console.log(JSON.stringify({ times: g.length, median: g[g.length >> 1]?.toFixed(1), max: g.at(-1)?.toFixed(1), "longer than 5 ms": g.filter((x) => x > 5).length, all: g.slice(-10).map((x) => +x.toFixed(1)) }))`
  const p = spawn(process.execPath, ["-e", code, ob.at(path)], { stdio: ["ignore", "pipe", "inherit"] })
  let out = ""
  p.stdout.on("data", (d) => (out += d))
  const done = new Promise((r) => p.on("close", r))
  // Like typing: Obsidian saves, the plugin starts to read, and the next save falls into it.
  const n = await run(`const end = performance.now() + 24000; let n = 0; while (performance.now() < end) { await app.vault.process(file("${path}"), (s) => s + "x"); n++; await new Promise((r) => setTimeout(r, 100 + Math.random() * 500)) } return n`)
  await done
  return { saves: n, ...JSON.parse(out) }
})
ob.kill()
process.exit(0)
