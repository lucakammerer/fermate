/* eslint-disable no-undef */
import { sleep, start, step, until } from "./lib.mjs"

const [root, plugin] = process.argv.slice(2)
const cards = (n, word, back) => Array.from({ length: n }, (_, i) => `- ${word} ${i} >> ${back}\n`).join("")
const ob = await start({ root, plugin: plugin || undefined, notes: { "Cards.md": `${cards(60, "Plain", "answer")}${cards(5, "Math", "$\\int_0^1 x^2\\,dx$")}${cards(5, "Embed", "![[Long]] and [[Long]]")}`, "course.md": "---\nnew_per_day: 1000\n---\n", "Long.md": "Text\n\n".repeat(400) } })
const { run, press, modal, logged } = ob
/** Only cards whose question starts like this are asked. */
const only = (word) => run(`plugin.queueOld ??= plugin.queue; plugin.queue = function (c) { return plugin.queueOld.call(this, c).filter((x) => x.front.startsWith("${word}") && !plugin.states.has(x.key)) }; await plugin.refresh()`)
const state = async () => ((await modal()) ? /Easy/.test(await modal()) ? "answer" : /Show answer/.test(await modal()) ? "question" : "other" : "closed")

const ODD = { image: "![](https://example.com/none.png)", frame: "<iframe src='https://example.com'></iframe>", missing: "![[Nowhere]]", pdf: "![[Broken.pdf]]", canvas: "![[Board.canvas]]", audio: "![[Sound.mp3]]", formula: "$\\frac{$", itself: "![[Odd]]", query: "`= this.file.name`" }
ob.put("Odd.md", Object.entries(ODD).map(([name, back]) => `- Odd ${name} >> ${back}\n`).join(""))
for (const f of ["Broken.pdf", "Board.canvas", "Sound.mp3"]) ob.put(f, "broken")
await sleep(1500)
for (const name of Object.keys(ODD))
  await step(`a card with ${name}`, async () => {
    await only(`Odd ${name}`)
    await ob.review()
    const s = Date.now()
    await press(" ")
    const ms = await until("the answer", async () => (await state()) === "answer" && Date.now() - s, 8000)
    return `${ms} ms until the answer`
  }, ob)
void until
ob.kill()
process.exit(0)
