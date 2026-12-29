/** node speed.mjs <tree> <folder of 10,000 notes made by scripts/gates.ts> */
import { join, resolve, basename } from "node:path"
import { cpSync, rmSync, writeFileSync } from "node:fs"
import { core, say } from "./common.mjs"
const [tree, dir] = process.argv.slice(2)
const { Vault } = await core(tree)
const label = basename(resolve(tree))
const own = `${dir}-${label}`
cpSync(dir, own, { recursive: true, filter: (p) => !p.includes(".fermate") })
const time = async (what, n, run) => {
  const all = []
  for (let i = 0; i < n; i++) {
    const start = performance.now()
    await run(i)
    all.push(performance.now() - start)
  }
  all.sort((a, b) => a - b)
  say(`RESULT ${label} ${what}: median ${all[n >> 1].toFixed(1)} ms, slowest ${all.at(-1).toFixed(1)} ms`)
}
let v
await time("first opening", 1, async () => (v = await Vault.open(own)))
await v.close()
await time("opening again", 5, async () => (await Vault.open(own)).close())
v = await Vault.open(own)
await time("append", 100, (i) => v.append(`Folder ${i}/Note ${i}.md`, "- line"))
const cards = v.cards().filter((c) => c.blockId).slice(0, 100)
await time("grade", 100, (i) => v.grade(cards[i].key, 3))
await time("grade a new card", 30, () => v.grade(v.cards().find((c) => !c.blockId).key, 3))
await time("rename", 20, (i) => v.rename(`Folder ${i}/Note ${i}.md`, `Folder ${i}/New ${i}.md`))
await time("rename of a folder", 5, (i) => v.renameFolder(`Folder ${50 + i}`, `Moved ${i}`))
for (let i = 0; i < 3000; i++) writeFileSync(join(own, `Folder ${70 + (i % 20)}/Extra ${i}.md`), `- q${i} >> a\n`)
await time("reading 3000 new notes", 1, () => v.sync())
await v.close()
rmSync(own, { recursive: true, force: true })
process.exit(0)
