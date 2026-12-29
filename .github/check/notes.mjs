/* eslint-disable no-undef */
import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { sleep, start, step } from "./lib.mjs"

const [root, plugin] = process.argv.slice(2)
const bytes = {
  "CRLF.md": "# Windows\r\n\r\n- Crlf >> kept\r\n- Other >> kept\r\n",
  "Mixed.md": "# Mixed\r\n\n- Mixed >> kept\n- Other >> kept\r\n",
  "Mark.md": "\uFEFF# Mark\n\n- Mark >> kept\n",
  "Open end.md": "# End\n\n- Open >> end",
  "Latin.md": Buffer.from("# Gr\u00f6\u00dfe\n\n- Latin >> Ma\u00df\n", "latin1"),
  "Properties.md": "---\ntitle:   \"Odd  spaces\"\naliases: [a >> b]\n---\n- Properties >> kept\n",
  "Tabs.md": "- a\n\t- Tabs >> kept   \n\n\n\n",
}
const ob = await start({ root, plugin: plugin || undefined, notes: { ...bytes, "Two.md": "# Two\n\n- Two >> panes\n", "Out.md": "# Out\n\n- Out >> side\n- Second >> card\n", "Locked.md": "# Locked\n\nText\n", "Free.md": "- Free >> card\n- Free 2 >> card\n", "Moved.md": "- Moved >> card\n", "Gone.md": "- Gone >> card\n" } })
const { run, read, put, at } = ob
const save = "await Promise.all(app.workspace.getLeavesOfType('markdown').map((l) => l.view.save()))"

/** Another program writes, and `gap` ms later the review is opened or a card graded. `forced` is what the plugin does, otherwise Obsidian saves on its own. */
async function outside({ typed, forced, gap }) {
  const text = "# Out\n\n- Out >> side\n- Second >> card\n"
  put("Out.md", text)
  await run(`app.workspace.detachLeavesOfType("markdown")`)
  await sleep(400)
  await ob.open("Out.md")
  await sleep(600)
  if (typed) await run(`app.workspace.activeLeaf.view.editor.replaceRange("typed ", { line: 2, ch: 2 })`)
  const tmp = at(".x.tmp")
  writeFileSync(tmp, `${text}\nFrom the phone\n`)
  renameSync(tmp, at("Out.md"))
  if (gap) await sleep(gap)
  if (forced) await run(save)
  await sleep(3500)
  const disk = read("Out.md")
  return `${disk.includes("From the phone") ? "phone kept" : "PHONE LOST"}${typed ? `, ${disk.includes("typed ") ? "typed kept" : "TYPED LOST"}` : ""}`
}

await step("Obsidian alone: a note is opened, and another one after it", async () => {
  const out = {}
  await run(`app.plugins.disablePlugin("fermate")`)
  for (const [path, before] of Object.entries(bytes)) {
    await ob.open(path)
    await sleep(600)
    const first = readFileSync(at(path)).equals(Buffer.from(before))
    await ob.open("Two.md")
    await sleep(2500)
    out[path] = `${first ? "same" : "CHANGED"} while open, ${readFileSync(at(path)).equals(Buffer.from(before)) ? "same" : "CHANGED"} after`
  }
  await run(`await app.plugins.enablePlugin("fermate")`)
  await sleep(1000)
  return out
})
await step("a review is opened while a note with Windows endings is open in another tab, nothing typed", async () => {
  put("CRLF.md", bytes["CRLF.md"])
  await sleep(500)
  await run(`app.workspace.detachLeavesOfType("markdown")`)
  await ob.open("CRLF.md", "source", "'tab'")
  await sleep(600)
  await ob.review()
  await sleep(300)
  const now = readFileSync(at("CRLF.md")).equals(Buffer.from(bytes["CRLF.md"]))
  await ob.close()
  return now ? "same bytes" : "CHANGED"
}, ob)
await step("typed, another program saves, and the plugin saves within milliseconds", async () => {
  const out = {}
  for (const forced of [true, false]) for (const gap of [0, 3, 8]) {
    let lost = 0
    for (let i = 0; i < 12; i++) if ((await outside({ typed: true, forced, gap })).includes("PHONE LOST")) lost++
    out[`${forced ? "saved by the plugin" : "Obsidian alone"}, ${gap} ms`] = `${lost} of 12 lost`
  }
  return out
})
ob.kill()
process.exit(0)

