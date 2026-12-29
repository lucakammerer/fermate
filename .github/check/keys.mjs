/* eslint-disable no-undef */
import { sleep, start, step, until } from "./lib.mjs"

const [root, plugin] = process.argv.slice(2)
const cards = (n, word, back) => Array.from({ length: n }, (_, i) => `- ${word} ${i} >> ${back}\n`).join("")
const ob = await start({ root, plugin: plugin || undefined, notes: { "Cards.md": `${cards(60, "Plain", "answer")}${cards(5, "Math", "$\\int_0^1 x^2\\,dx$")}${cards(5, "Embed", "![[Long]] and [[Long]]")}`, "course.md": "---\nnew_per_day: 1000\n---\n", "Long.md": "Text\n\n".repeat(400) } })
const { run, press, modal, logged } = ob
/** Only cards whose question starts like this are asked. */
const only = (word) => run(`plugin.queueOld ??= plugin.queue; plugin.queue = function (c) { return plugin.queueOld.call(this, c).filter((x) => x.front.startsWith("${word}") && !plugin.states.has(x.key)) }; await plugin.refresh()`)
const state = async () => ((await modal()) ? /Easy/.test(await modal()) ? "answer" : /Show answer/.test(await modal()) ? "question" : "other" : "closed")

await run(`plugin.registerMarkdownPostProcessor((el) => {
  if (!window.how || !el.textContent.includes("Plain")) return
  if (window.how === "fails") throw new Error("broken plugin")
  return new Promise((r) => window.how === "takes 3 s" && setTimeout(r, 3000))
})`)
for (const how of ["fails", "never ends", "takes 3 s"])
  await step(`another plugin that draws text ${how}`, async () => {
    await only("Plain")
    await run(`window.how = "${how}"; app.commands.executeCommandById("fermate:review")`)
    await sleep(1500)
    const out = {}
    const look = async (when) => (out[when] = (await modal()).replace(/\n+/g, " / "))
    await look("opened")
    const before = logged().length
    await press(" ")
    await sleep(1500)
    await look("Space, 1.5 s")
    await press("3")
    await sleep(1500)
    await look("3, 1.5 s")
    await sleep(5000)
    await look("5 s later")
    await ob.close()
    await run(`app.commands.executeCommandById("fermate:review")`)
    await sleep(1500)
    await press(" ")
    await sleep(1500)
    await look("opened again, Space")
    await run(`window.how = ""`)
    return { counted: logged().length - before, notices: await ob.notices(), ...out }
  }, ob)
void until
ob.kill()
process.exit(0)
