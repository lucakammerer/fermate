/* eslint-disable no-undef */
import { cpSync, existsSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Vault } from "../../packages/core/src/node/index.ts"
import { LOG, sleep, start, step, until } from "./lib.mjs"

const notes = { "Bio.md": Array.from({ length: 8 }, (_, i) => `- Card ${i} >> answer ^g-00000${i}\n`).join(""), "New.md": "- Fresh >> card\n" }
const root = process.argv[2]
const [a, b] = await Promise.all([start({ root, notes, port: 9222 }), start({ root, notes, port: 9223 })])
const base = new Map()
let n = 0
/** Like Syncthing: a file that changed on both sides stays as the newer one, and the older one goes next to it. */
function sync(path) {
  const [x, y] = [a, b].map((o) => o.at(path))
  const [p, q] = [x, y].map((f) => (existsSync(f) ? readFileSync(f, "utf8") : undefined))
  if (p === q) return "same"
  const old = base.get(path) ?? notes[path]
  const [newer, older] = q === old ? [x, y] : p === old ? [y, x] : statSync(x).mtimeMs > statSync(y).mtimeMs ? [x, y] : [y, x]
  let how = "copied"
  if (p !== old && q !== old) {
    how = "conflict"
    const copy = path.replace(/(\.\w+)$/, `.sync-conflict-20261229-12000${n++}-ABCDEFG$1`)
    for (const o of [a, b]) cpSync(older, o.at(copy))
  }
  cpSync(newer, older)
  base.set(path, readFileSync(newer, "utf8"))
  return how
}
const grade = (o, key, rating) => o.run(`await plugin.refresh(); return (await plugin.grade(plugin.cardByKey.get("${key}"), ${rating}, 1)).id`)
const view = (o) => o.run(`await plugin.poll(); return Object.fromEntries([...plugin.states].map(([k, s]) => [k, s.history.map((h) => h.id).join()]).sort())`)

await step("two devices grade, sync, undo and grade again", async () => {
  const made = []
  const out = { syncs: [] }
  for (const k of [0, 1, 2]) made.push([`g-00000${k}:f`, await grade(a, `g-00000${k}:f`, 3)])
  for (const k of [2, 3, 4]) made.push([`g-00000${k}:f`, await grade(b, `g-00000${k}:f`, 2)])
  out.syncs.push(sync(LOG))
  for (const [o, k] of [[a, 5], [b, 6], [a, 2], [b, 2]]) made.push([`g-00000${k}:f`, await grade(o, `g-00000${k}:f`, 3)])
  const undone = made.pop()
  await b.run(`await plugin.undo(plugin.entries.find((e) => e.id === "${undone[1]}"))`)
  out.syncs.push(sync(LOG))
  await sleep(300)
  const [x, y] = [await view(a), await view(b)]
  const want = {}
  for (const [k, id] of made) (want[k] ??= []).push(id)
  const flat = (v) => JSON.stringify(Object.entries(v).map(([k, ids]) => [k, String(ids).split(",").sort()]).sort())
  return { ...out, "both the same": flat(x) === flat(y), "each review once": flat(x) === flat(want), want, got: x }
})
await step("both grade a card without an id before they sync", async () => {
  for (const o of [a, b]) await o.run(`await plugin.refresh(); await plugin.grade(plugin.cards.find((c) => c.path === "New.md"), 3, 1)`)
  const how = [sync("New.md"), sync(LOG)]
  await sleep(1500)
  return { how, cards: await a.run(`await plugin.refresh(); return plugin.cards.filter((c) => c.front === "Fresh").map((c) => [c.path, c.key, plugin.reps(c.key)])`) }
})
await step("order and number of the cards as in Fermate", async () => {
  cpSync("demo-vault", a.vault, { recursive: true, filter: (s) => !s.includes(".fermate") && !s.includes(".obsidian") })
  a.put("Upper.MD", "- Upper >> case\n")
  a.put("node_modules/x/README.md", "- Package >> card\n")
  a.put("Templates/T.md", "- Template >> card\n")
  a.put("\u00c4hnlich.md", "- Umlaut >> card\n")
  a.put("Zebra 2.md", "- z >> 1 ^g-zzzzzz\n")
  a.put("Zebra.md", "- z >> 1 ^g-zzzzzz\n")
  b.put("Behind.md", "- Behind >> link\n")
  symlinkSync(b.at("Behind.md"), a.at("Linked.md"))
  await sleep(3000)
  const fermate = await Vault.open(a.vault)
  const mine = await a.run(`await plugin.refresh(); return [plugin.cards.map((c) => c.path + " " + c.key), plugin.queue().map((c) => c.path + " " + c.key)]`)
  const theirs = [fermate.cards(), fermate.queue()].map((l) => l.map((c) => `${c.path} ${c.key}`))
  await fermate.close()
  return ["cards", "queue"].map((what, i) => ({ what, plugin: mine[i].length, fermate: theirs[i].length, "only in the plugin": mine[i].filter((c) => !theirs[i].includes(c)), "only in Fermate": theirs[i].filter((c) => !mine[i].includes(c)), "same order": JSON.stringify(mine[i].filter((c) => theirs[i].includes(c))) === JSON.stringify(theirs[i].filter((c) => mine[i].includes(c))) }))
})
void [join, until, writeFileSync]
a.kill()
b.kill()
process.exit(0)
