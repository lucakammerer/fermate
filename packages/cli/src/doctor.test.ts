import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Vault } from "@fermate/core/node"
import { expect, it } from "vitest"
import { doctor } from "./doctor"

it("does not take a link to a name with a # for a broken one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-doctor-"))
  writeFileSync(join(dir, "C# basics.md"), "")
  writeFileSync(join(dir, "a.md"), "[[C# basics]] [[C# basics#Types|x]] [[#Here]] [[Nowhere#Top]]\n")
  const vault = await Vault.open(dir)
  try {
    const broken = doctor(vault).filter((f) => f.level === "warn")
    expect(broken.map((f) => /Nowhere/.test(f.message))).toEqual([true])
  } finally {
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
