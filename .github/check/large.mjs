/* eslint-disable no-undef */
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
await step("8 cards, keys come every 0.5 s whether the window is ready or not", async () => {
  await run(`app.commands.executeCommandById("fermate:review")`)
  await until("a card", async () => /Show answer/.test(await modal()), 60_000)
  await run(`window.keys = []; window.addEventListener("keydown", (e) => window.keys.push([e.key, document.querySelector(".fermate-grade") ? "answer" : "question"]), true)`)
  const before = logged().length
  for (let i = 0; i < 8; i++) for (const key of [" ", "4"]) {
    void press(key)
    await sleep(500)
  }
  await sleep(15_000)
  const got = logged().slice(before)
  return { counted: got.length, cards: new Set(got.map((e) => e.key)).size, "keys and what was on the screen": (await run(`return window.keys`)).map((k) => k.join(" ")).join(", ") }
}, ob)
ob.kill()
process.exit(0)
