/* eslint-disable no-undef */
import { chmodSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { LOG, sleep, start, step, until } from "./lib.mjs"

const [root, plugin] = process.argv.slice(2)
const isNew = !plugin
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
const save = isNew ? "await plugin.saveNotes()" : "await Promise.all(app.workspace.getLeavesOfType('markdown').map((l) => l.view.save()))"
const show = (b) => JSON.stringify(Buffer.from(b).toString("latin1"))

for (const mode of ["source", "preview"])
  await step(`opening a review leaves open notes as they are (${mode})`, async () => {
    const out = {}
    for (const [path, before] of Object.entries(bytes)) {
      await ob.open(path, mode)
      await sleep(300)
      const m = statSync(at(path)).mtimeMs
      await ob.review()
      await ob.close()
      await sleep(200)
      const now = readFileSync(at(path))
      out[path] = `${Buffer.from(before).equals(now) ? "same bytes" : `CHANGED ${show(now)}`}, ${statSync(at(path)).mtimeMs === m ? "not written" : "written"}`
    }
    return out
  }, ob)

await step("a grade in an open note changes only its line", async () => {
  const out = {}
  for (const [path, before] of Object.entries(bytes)) {
    put(path, before)
    await ob.open(path)
    await sleep(400)
    const error = await run(`await plugin.refresh(); const c = plugin.cards.find((c) => c.path === ${JSON.stringify(path)} && !c.front.includes("Other")); try { await plugin.grade(c, 3, 1) } catch (e) { return e.message }`)
    await sleep(2500)
    const now = readFileSync(at(path))
    const without = Buffer.from(now.toString("latin1").replace(/ \^g-\w{6}/, ""), "latin1")
    out[path] = `${without.equals(Buffer.from(before)) ? "only the id" : "MORE CHANGED"} ${show(now)}${error ? `, ${error}` : ""}`
  }
  return out
})

for (const popout of [false, true])
  await step(`one note in two ${popout ? "windows" : "panes"}, typed in one, saved at once`, async () => {
    put("Two.md", "# Two\n\n- Two >> panes\n")
    await run(`app.workspace.detachLeavesOfType("markdown")`)
    await sleep(300)
    await ob.open("Two.md", "source", "'tab'")
    await ob.open("Two.md", "source", popout ? "'window'" : "'split'")
    await sleep(1200)
    const out = []
    for (const i of [0, 1]) {
      const r = await run(`
        const views = app.workspace.getLeavesOfType("markdown").map((l) => l.view)
        views[${i}].editor.replaceRange("typed in ${i} ", { line: 2, ch: 2 })
        ${save}
        return { panes: views.length, instance: views.map((v) => v.constructor === views[0].constructor), editors: views.map((v) => v.editor.getValue()) }`)
      const disk = read("Two.md")
      await sleep(3000)
      out.push({ ...r, disk, later: read("Two.md"), laterEditors: await run(`return app.workspace.getLeavesOfType("markdown").map((l) => l.view.editor.getValue())`) })
    }
    await run(`app.workspace.detachLeavesOfType("markdown")`)
    return out
  })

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
await step("a save of another program right before the plugin saves the open note", async () => {
  const out = {}
  for (const typed of [false, true]) for (const gap of [0, 20, 100, 500]) for (const forced of [true, false]) {
    const key = `${typed ? "typed" : "nothing typed"}, ${gap} ms, ${forced ? "saved by the plugin" : "Obsidian alone"}`
    const all = []
    for (let i = 0; i < 3; i++) all.push(await outside({ typed, gap, forced }))
    out[key] = [...new Set(all)].join(" | ")
  }
  return out
})
await step("another program deletes the open note right before", async () => {
  const out = {}
  for (const typed of [false, true]) {
    put("Out.md", "# Out\n\n- Out >> side\n")
    await until("the note", () => run(`return !!file("Out.md")`))
    await ob.open("Out.md")
    await sleep(500)
    if (typed) await run(`app.workspace.activeLeaf.view.editor.replaceRange("typed ", { line: 2, ch: 2 })`)
    rmSync(at("Out.md"))
    const error = await run(`try { ${save} } catch (e) { return e.message }`)
    await sleep(2500)
    out[typed ? "typed" : "nothing typed"] = { error, disk: read("Out.md") }
  }
  return out
})
if (isNew) {
  await step("an open note that cannot be saved, and a card in another one", async () => {
    await ob.open("Locked.md")
    await sleep(400)
    chmodSync(at("Locked.md"), 0o444)
    await run(`app.workspace.activeLeaf.view.editor.replaceRange("typed ", { line: 2, ch: 0 })`)
    const error = await run(`await plugin.refresh(); try { await plugin.grade(plugin.cards.find((c) => c.path === "Free.md" && !c.blockId), 3, 1) } catch (e) { return e.message }`)
    chmodSync(at("Locked.md"), 0o644)
    return { error, notices: await ob.notices(), free: read("Free.md") }
  })
  await step("renamed and deleted while the card is shown", async () => {
    const out = {}
    for (const [name, act] of [["Moved", () => renameSync(at("Moved.md"), at("Moved there.md"))], ["Gone", () => rmSync(at("Gone.md"))]]) {
      await run(`plugin.queueOld ??= plugin.queue; plugin.queue = function (c) { const q = plugin.queueOld.call(this, c); return [...q.filter((x) => x.front === "${name}"), ...q.filter((x) => x.front !== "${name}")] }`)
      await ob.review()
      const before = ob.logged().length
      await ob.press(" ")
      await sleep(300)
      act()
      await sleep(100)
      await ob.press("3")
      await sleep(1500)
      out[name] = { notices: await ob.notices(), logged: ob.logged().slice(before), modal: await ob.modal(), "comes back": read(`${name}.md`) }
      await ob.close()
    }
    await run(`plugin.queue = plugin.queueOld`)
    return out
  })
  await step("the log cannot be written, then it is deleted, then it has no ending", async () => {
    const grade = (n) => run(`await plugin.refresh(); const c = plugin.cards.find((c) => c.front === "Free ${n}" || c.front === "Free"); try { return (await plugin.grade(c, 3, 1)).key } catch (e) { return "refused: " + e.message }`)
    const out = { first: await grade(2) }
    chmodSync(at(LOG), 0o444)
    out["read-only"] = await grade(2)
    chmodSync(at(LOG), 0o644)
    out["again"] = await grade(2)
    const all = ob.logged().length
    rmSync(at(LOG))
    out["after it was deleted"] = [await grade(2), ob.logged().length, all]
    writeFileSync(at(LOG), read(LOG).trimEnd())
    out["without an ending"] = [await grade(2), ob.logged().length]
    writeFileSync(at(LOG), `${read(LOG)}{"id":"torn","key":"g-`)
    out["half a line"] = [await grade(2), read(LOG).split("\n").length]
    writeFileSync(at(".fermate/reviews.sync-conflict-20261229-120000-ABCDEFG.jsonl"), `${read(LOG).split("\n")[0]}\n${JSON.stringify({ id: "phone", key: "g-aaaaaa:f", rating: 3, ts: new Date().toISOString() })}\n`)
    out["conflict copy"] = await run(`await plugin.poll(); return [plugin.entries.filter((e) => e.id === "phone").length, plugin.entries.length, new Set(plugin.entries.map((e) => e.id)).size]`)
    return out
  })
}
ob.kill()
process.exit(0)
