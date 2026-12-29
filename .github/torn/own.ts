// Own writes one after the other, and a rename that changes 300 notes.
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Vault } from "../../packages/core/src/node/index"

const dir = mkdtempSync(join(tmpdir(), "own-"))
writeFileSync(join(dir, "Cell.md"), "x\n")
writeFileSync(join(dir, "a.md"), "- a >> b\n")
for (let i = 0; i < 300; i++) writeFileSync(join(dir, `${i}.md`), "[[Cell]]\n")
await new Promise((r) => setTimeout(r, 300))
const vault = await Vault.open(dir)
for (let round = 0; round < 3; round++) {
  let start = performance.now()
  for (let i = 0; i < 500; i++) await vault.append("a.md", `line ${i}`)
  console.log(`500 appends ${Math.round(performance.now() - start)} ms`)
  start = performance.now()
  await vault.rename(round ? `Cell ${round}.md` : "Cell.md", `Cell ${round + 1}.md`)
  console.log(`rename with 300 links ${Math.round(performance.now() - start)} ms`)
}
await vault.close()
