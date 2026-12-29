// What a vault in this folder can do: tsx recheck/disk.ts <folder>
import { closeSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Vault } from "../packages/core/src/node/index"

const root = mkdtempSync(join(process.argv[2], "v-"))
const probe = (path: string) => {
  try {
    const fd = openSync(path, "r")
    try {
      fsyncSync(fd)
      return "ok"
    } finally {
      closeSync(fd)
    }
  } catch (e) {
    return `${(e as NodeJS.ErrnoException).syscall} ${(e as NodeJS.ErrnoException).code}`
  }
}
console.log("flush of a folder:", probe(root))
mkdirSync(join(root, "Bio"))
writeFileSync(join(root, "Bio/a.md"), "- a >> b\n")
const steps: [string, (v: Vault) => unknown][] = [
  ["create", (v) => v.create("New/c", "- c >> d\n")],
  ["edit", (v) => v.append("Bio/a.md", "- e >> f\n")],
  ["grade", (v) => v.grade(v.cards()[0].key, 3)],
  ["undo", (v) => v.undo()],
  ["rename", (v) => v.rename("New/c.md", "New/d.md")],
  ["rename a folder", (v) => v.renameFolder("New", "Newer")],
  ["trash", (v) => v.trash("Newer/d.md")],
]
let failed = 0
try {
  const vault = await Vault.open(root)
  for (const [name, run] of steps) {
    try {
      await run(vault)
      console.log(`ok   ${name}`)
    } catch (e) {
      failed++
      console.log(`FAIL ${name}: ${(e as Error).message}`)
    }
  }
  await vault.close()
} catch (e) {
  failed++
  console.log(`FAIL open: ${(e as Error).stack}`)
}
console.log(existsSync(root) ? `${failed} failed` : "gone")
process.exitCode = failed ? 1 : 0
