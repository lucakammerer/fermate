/* eslint-disable no-undef */
import { readFileSync, writeFileSync } from "node:fs"
import { Vault } from "../../packages/core/src/node/index.ts"
import { LOG, sleep, start, step, until } from "./lib.mjs"

const lines = (n, word) => Array.from({ length: n }, (_, i) => `- ${word} ${i} >> answer ${i}\n`).join("")
const ob = await start({ root: process.argv[2], notes: { "Small.md": lines(3, "Small"), "Open.md": lines(3, "Open"), "Grade.md": lines(3, "Grade") } })
const { run, read, put, at } = ob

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
      await sleep(Math.random() * (busy ? 150 : 6))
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
  const all = []
  for (let round = 0; round < 12; round++) {
    const note = `Race ${round}.md`
    put(note, lines(80, `Race ${round}`))
    const fermate = await Vault.open(ob.vault, { watch: true })
    try {
      await until("the cards in both", async () => (await run(`await plugin.refresh(); return plugin.cards.filter((c) => c.path === "${note}").length`)) === 80)
      const keys = fermate.cards().filter((c) => c.path === note).map((c) => c.key)
      const own = run(`for (const c of plugin.cards.filter((c) => c.path === "${note}").slice(40)) await plugin.grade(c, 3, 1).catch(() => {})`)
      let ok = 0, first
      for (const key of keys.slice(0, 40)) {
        await fermate.grade(key, 3).then(() => ok++, (e) => {
          const f = fermate.files().find((x) => x.path === note)
          first ??= { at: performance.now(), error: e.message, "size in the index": f?.size, "cards in the index": f?.cards, "size on the disk": readFileSync(at(note)).length }
        })
      }
      if (first) {
        await until("the cards in Fermate", () => fermate.cardByKey(keys[39]), 20_000)
        first["ms until the index has them again"] = Math.round(performance.now() - first.at)
        delete first.at
      }
      await own
      await sleep(500)
      let again = 0
      if (first) for (const key of keys.slice(0, 40)) await fermate.grade(key, 3, { reps: 0 }).then(() => again++, () => {})
      const text = read(note)
      const mine = ob.logged().filter((e) => text.includes(`^${e.key.split(":")[0]}\n`))
      all.push({ ok, first, "graded at a second try": again, lines: text.split("\n").length - 1, "cards with a review": new Set(mine.map((e) => e.key)).size, "cards with two": mine.length - new Set(mine.map((e) => e.key)).size })
    } finally {
      await fermate.close()
    }
  }
  return all.map((x) => JSON.stringify(x)).join("\n")
})
await step("the note is open and somebody types in it while Fermate appends", async () => {
  put("Inbox.md", base)
  const fermate = await Vault.open(ob.vault, { watch: true })
  try {
    await ob.open("Inbox.md")
    for (let i = 0; i < 400; i++) {
      const own = run(`app.workspace.activeLeaf.view.editor.replaceRange("typed ${i} ", { line: 0, ch: 0 }); await app.workspace.activeLeaf.view.save()`)
      await sleep(Math.random() * 4)
      await append(fermate, i).catch(() => {})
      await own
      if (!read("Inbox.md").includes("Line 150 of")) {
        const disk = read("Inbox.md").slice(0, 80)
        await sleep(4000)
        return { round: i, "on the disk": disk, "4 s later on the disk": read("Inbox.md").slice(0, 80), "in the editor": (await run(`return app.workspace.activeLeaf.view.editor.getValue()`)).slice(0, 80) }
      }
      await sleep(120)
    }
    return "never lost in 400 rounds"
  } finally {
    await fermate.close()
  }
})
for (const size of [0, 100_000])
  await step(`both grade the same card at once, a log of ${size} reviews`, async () => {
    put("Same.md", Array.from({ length: 60 }, (_, i) => `- Same ${size} ${i} >> x ^g-${size ? "b" : "a"}${String(i).padStart(5, "0")}\n`).join(""))
    if (size) writeFileSync(at(LOG), Array.from({ length: size }, (_, i) => `${JSON.stringify({ id: `old${i}`, key: `g-old${i % 999}:f`, rating: 3, ts: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(), ms: 4000, src: "web" })}\n`).join(""))
    const fermate = await Vault.open(ob.vault, { watch: true })
    try {
      await until("the cards", async () => (await run(`await plugin.refresh(); return plugin.cards.filter((c) => c.path === "Same.md" && c.front.startsWith("Same ${size} ")).length`)) === 60)
      const times = []
      for (let i = 0; i < 60; i++) {
        const key = `g-${size ? "b" : "a"}${String(i).padStart(5, "0")}:f`
        const own = run(`const s = performance.now(); await plugin.grade(plugin.cardByKey.get("${key}"), 3, 1, 0).catch(() => {}); return performance.now() - s`)
        await sleep(Math.random() * (size ? 80 : 8))
        await fermate.grade(key, 3, { reps: 0, src: "web" }).catch(() => {})
        times.push(await own)
        await sleep(10)
      }
      const got = ob.logged().filter((e) => e.key?.startsWith(size ? "g-b" : "g-a"))
      return { cards: new Set(got.map((e) => e.key)).size, "counted twice": got.length - new Set(got.map((e) => e.key)).size, "ms of a grade": Math.round(times.sort((a, b) => a - b)[30]) }
    } finally {
      await fermate.close()
    }
  })
ob.kill()
process.exit(0)
