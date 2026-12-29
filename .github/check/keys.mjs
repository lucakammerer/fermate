/* eslint-disable no-undef */
import { sleep, start, step, until } from "./lib.mjs"

const [root, plugin] = process.argv.slice(2)
const isNew = !plugin
const cards = (n, word, back) => Array.from({ length: n }, (_, i) => `- ${word} ${i} >> ${back}\n`).join("")
const ob = await start({ root, plugin: plugin || undefined, notes: { "Cards.md": `${cards(60, "Plain", "answer")}${cards(5, "Math", "$\\int_0^1 x^2\\,dx$")}${cards(5, "Embed", "![[Long]] and [[Long]]")}`, "course.md": "---\nnew_per_day: 1000\n---\n", "Long.md": "Text\n\n".repeat(400) } })
const { run, press, modal, logged } = ob
/** Only cards whose question starts like this are asked. */
const only = (word) => run(`plugin.queueOld ??= plugin.queue; plugin.queue = function (c) { return plugin.queueOld.call(this, c).filter((x) => x.front.startsWith("${word}") && !plugin.states.has(x.key)) }; await plugin.refresh()`)
const state = async () => ((await modal()) ? /Easy/.test(await modal()) ? "answer" : /Show answer/.test(await modal()) ? "question" : "other" : "closed")

for (const word of ["Plain", "Math", "Embed"])
  await step(`Space, then 3 after a gap: ${word}`, async () => {
    await only(word)
    const out = {}
    for (const gap of [0, 20, 50, 100, 200]) {
      const before = logged().length
      await ob.review()
      await sleep(300)
      await press(" ")
      if (gap) await sleep(gap)
      await press("3")
      await sleep(900)
      out[`${gap} ms`] = logged().length > before ? "counted" : `swallowed, shows the ${await state()}`
      await ob.close()
    }
    return out
  }, ob)
await step("20 cards with Space and 3, a key every 120 ms", async () => {
  await only("Plain")
  await ob.review()
  const before = logged().length
  for (let i = 0; i < 20; i++) {
    await press(" ")
    await sleep(120)
    await press("3")
    await sleep(120)
  }
  await sleep(1500)
  return `${logged().length - before} of 20 counted`
}, ob)
await step("a double click on a grade", async () => {
  await only("Plain")
  await ob.review()
  const before = logged().length
  await press(" ")
  await sleep(600)
  await ob.click(".fermate-grade", 2, 2, 120)
  await sleep(1000)
  return { graded: logged().length - before, "next card shows the": await state() }
}, ob)
await step("the first button has the focus: Enter, Enter", async () => {
  await only("Plain")
  await ob.review()
  const before = logged().length
  const focus = await run(`return document.activeElement?.className + " " + document.activeElement?.tagName`)
  await press("Enter")
  await sleep(500)
  const mid = await state()
  await press("Enter")
  await sleep(800)
  return { focus, "after the first": mid, graded: logged().length - before }
}, ob)
await step("two reviews open at once", async () => {
  await only("Plain")
  const before = logged().length
  await run(`app.commands.executeCommandById("fermate:review"); app.commands.executeCommandById("fermate:review")`)
  await sleep(700)
  await press(" ")
  await sleep(300)
  await press("3")
  await sleep(700)
  await press("Escape")
  await sleep(300)
  await press(" ")
  await sleep(300)
  await press("3")
  await sleep(700)
  return { keys: logged().slice(before).map((e) => e.key), notices: await ob.notices() }
}, ob)
await step("closed right after a grade", async () => {
  await only("Plain")
  await ob.review()
  const before = logged().length
  await press(" ")
  await sleep(300)
  await press("3")
  await press("Escape")
  await sleep(800)
  return `${logged().length - before} of 1 counted`
}, ob)
for (const [name, body] of [["takes 3 s", "return new Promise((r) => setTimeout(r, 3000))"], ["never ends", "return new Promise(() => {})"], ["fails", "throw new Error('broken plugin')"]])
  await step(`another plugin draws links and ${name}`, async () => {
    await run(`app.plugins.plugins.fermate.registerMarkdownPostProcessor.call(plugin, window.slow = (el) => { if (window.isSlow && el.textContent.includes("Plain")) { ${body} } })`)
    await only("Plain")
    await run(`window.isSlow = true; app.commands.executeCommandById("fermate:review")`)
    await sleep(1500)
    const first = (await modal()).replace(/\n+/g, " / ")
    await press(" ")
    await sleep(1500)
    const second = (await modal()).replace(/\n+/g, " / ")
    const before = logged().length
    await press("3")
    await sleep(1000)
    const at3 = logged().length - before
    await sleep(6000)
    const third = (await modal()).replace(/\n+/g, " / ")
    await run(`window.isSlow = false`)
    return { "after 1.5 s": first, "Space, 1.5 s": second, "3 counted": at3, "7 s later": third }
  }, ob)
if (isNew)
  await step("u right after a grade, twice", async () => {
    await only("Plain")
    await ob.review()
    const before = logged().length
    await press(" ")
    await sleep(300)
    await press("3")
    await press("u")
    await press("u")
    await sleep(1200)
    return logged().slice(before).map((e) => (e.undo ? "undo" : e.key))
  }, ob)
void until
ob.kill()
process.exit(0)
