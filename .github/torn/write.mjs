/* eslint-disable no-undef */
import { Vault } from "../../packages/core/src/node/index.ts"
import { sleep, start, step, until } from "./lib.mjs"

const lines = (n, word) => Array.from({ length: n }, (_, i) => `- ${word} ${i} >> answer ${i}\n`).join("")
const ob = await start({ root: process.argv[2], notes: { "Small.md": lines(3, "Small"), "Open.md": lines(3, "Open"), "Grade.md": lines(3, "Grade") } })
const { run, read, put } = ob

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
await step("Fermate appends to a note while Obsidian saves it", () => race("append", 0, Number(process.argv[3] ?? 400), append))
for (const pace of [0, 150])
  await step(`both grade new cards of one note, ${pace ? `one about every ${pace} ms` : "as fast as they can"}: whose reviews lose their card`, async () => {
    const all = { rounds: 0, "graded by the web": 0, "graded by the plugin": 0, "refused in the web": 0, "refused in the plugin": 0, "id gone, review of the web": 0, "id gone, review of the plugin": 0, "text gone": 0 }
    for (let round = 0; round < (pace ? 4 : 12); round++) {
      const note = `Pair ${pace} ${round}.md`
      const text = lines(80, `Pair ${round}`)
      put(note, text)
      const fermate = await Vault.open(ob.vault, { watch: true })
      try {
        await until("the cards in both", async () => (await run(`await plugin.refresh(); return plugin.cards.filter((c) => c.path === "${note}").length`)) === 80)
        const keys = fermate.cards().filter((c) => c.path === note).map((c) => c.key)
        const before = ob.logged().length
        const own = run(`let no = 0; for (const c of plugin.cards.filter((c) => c.path === "${note}").slice(40)) { await plugin.grade(c, 3, 1).catch(() => no++); await new Promise((r) => setTimeout(r, Math.random() * ${2 * pace})) } return no`)
        for (const key of keys.slice(0, 40)) {
          await fermate.grade(key, 3, { src: "web" }).catch(() => all["refused in the web"]++)
          if (pace) await sleep(Math.random() * 2 * pace)
        }
        all["refused in the plugin"] += await own
        await sleep(500)
        const now = read(note)
        all.rounds++
        if (now.replace(/ \^g-\w{6}/g, "") !== text) all["text gone"]++
        for (const e of ob.logged().slice(before)) {
          const who = e.src === "web" ? "web" : "plugin"
          all[`graded by the ${who}`]++
          if (!now.includes(`^${e.key.split(":")[0]}\n`)) all[`id gone, review of the ${who}`]++
        }
      } finally {
        await fermate.close()
      }
    }
    return all
  })
ob.kill()
process.exit(0)
