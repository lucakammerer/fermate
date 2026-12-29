/* eslint-disable no-undef */
import { chmodSync, readFileSync } from "node:fs"
import { sleep, start, step } from "./lib.mjs"

const [root, plugin] = process.argv.slice(2)
const CRLF = "# Windows\r\n\r\n- Crlf >> kept\r\n- Other >> kept\r\n"
const cards = Array.from({ length: 12 }, (_, i) => `- Plain ${i} >> answer\n`).join("")
const ob = await start({ root, plugin: plugin || undefined, notes: { "CRLF.md": CRLF, "Cards.md": cards, "Locked.md": "# Locked\n\nText\n", "Free.md": "- Free 1 >> card\n- Free 2 >> card\n", "course.md": "---\nnew_per_day: 1000\n---\n" } })
const { run, press, modal, logged } = ob
const only = (word) => run(`plugin.queueOld ??= plugin.queue; plugin.queue = function (c) { return plugin.queueOld.call(this, c).filter((x) => x.front.startsWith("${word}") && !plugin.states.has(x.key)) }; await plugin.refresh()`)
const line = async () => (await modal()).replace(/\n+/g, " / ")

for (const mode of ["source", "preview"])
  await step(`line endings, open as ${mode}`, async () => {
    // Obsidian saves a note that it closes.
    await run(`app.workspace.detachLeavesOfType("markdown")`)
    await sleep(600)
    ob.put("CRLF.md", CRLF)
    await sleep(600)
    await ob.open("CRLF.md", mode)
    await sleep(600)
    const shown = readFileSync(ob.at("CRLF.md"), "utf8")
    await only("Crlf")
    await ob.review()
    await sleep(400)
    const opened = readFileSync(ob.at("CRLF.md"), "utf8")
    await press(" ")
    await sleep(500)
    await press("3")
    await sleep(800)
    const graded = readFileSync(ob.at("CRLF.md"), "utf8")
    return { "before the review": shown === CRLF ? "same" : "CHANGED", opened: opened === CRLF ? "same" : "CHANGED", graded: graded.replace(/ \^g-\w{6}/, "") === CRLF ? "only the id" : JSON.stringify(graded), "with an id": / \^g-\w{6}\r\n/.test(graded) }
  }, ob)

await step("typed into the note of the card, then graded at once", async () => {
  ob.put("CRLF.md", CRLF)
  await sleep(600)
  await run(`app.workspace.detachLeavesOfType("markdown")`)
  await ob.open("CRLF.md", "source")
  await sleep(600)
  await only("Crlf")
  await ob.review()
  await press(" ")
  await sleep(500)
  await run(`app.workspace.getLeavesOfType("markdown")[0].view.editor.replaceRange("typed ", { line: 3, ch: 2 })`)
  await press("3")
  await sleep(1000)
  return JSON.stringify(readFileSync(ob.at("CRLF.md"), "utf8"))
}, ob)

await step("another open note cannot be saved", async () => {
  await run(`app.workspace.detachLeavesOfType("markdown")`)
  await ob.open("Locked.md", "source")
  await sleep(600)
  chmodSync(ob.at("Locked.md"), 0o444)
  await run(`app.workspace.getLeavesOfType("markdown")[0].view.editor.replaceRange("typed ", { line: 2, ch: 0 })`)
  await only("Free")
  const before = logged().length
  await ob.review()
  for (const _ of [1, 2]) {
    await run(`app.workspace.getLeavesOfType("markdown")[0].view.editor.replaceRange("x", { line: 2, ch: 0 })`)
    await press(" ")
    await sleep(500)
    await press("3")
    await sleep(800)
  }
  const out = { counted: logged().length - before, notices: await ob.notices(), shows: await line(), free: ob.read("Free.md") }
  chmodSync(ob.at("Locked.md"), 0o644)
  await run(`app.workspace.detachLeavesOfType("markdown")`)
  return out
}, ob)

await run(`plugin.registerMarkdownPostProcessor((el) => {
  if (!window.how || !el.textContent.includes("Plain")) return
  if (window.how === "fails") throw new Error("broken plugin")
  return new Promise((r) => window.how === "takes 3 s" && setTimeout(r, 3000))
})`)
for (const how of ["fails", "never ends", "takes 3 s"])
  await step(`another plugin that draws text ${how}`, async () => {
    await only("Plain")
    await run(`window.how = "${how}"; app.commands.executeCommandById("fermate:review")`)
    const out = {}
    const before = logged().length
    for (const [key, name] of [["", "opened"], [" ", "Space"], ["3", "3"], [" ", "Space again"]]) {
      if (key) await press(key)
      await sleep(1500)
      out[name] = await line()
    }
    await sleep(3000)
    out["3 s later"] = await line()
    await run(`window.how = ""`)
    return { counted: logged().length - before, notices: await ob.notices(), ...out }
  }, ob)
ob.kill()
process.exit(0)
