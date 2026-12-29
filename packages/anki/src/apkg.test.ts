import { cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Vault, applyPlan } from "@fermate/core/node"
import { expect, it } from "vitest"
import { exportApkg, importApkg } from "./apkg"

it("round-trips cards and review history through an .apkg", async () => {
  const src = mkdtempSync(join(tmpdir(), "fermate-apkg-src-"))
  const dst = mkdtempSync(join(tmpdir(), "fermate-apkg-dst-"))
  cpSync(join(import.meta.dirname, "../../../demo-vault"), src, { recursive: true, filter: (s) => !s.includes(".fermate") })
  const a = await Vault.open(src)
  const b = await Vault.open(dst)
  try {
    const graded = await a.grade(a.cards().find((c) => c.kind === "basic" && c.variant === "f")!.key, 4)
    const bytes = exportApkg(a, { course: "Linear Algebra" })
    const plan = importApkg(bytes)
    expect(plan.files.map((f) => f.path).sort()).toEqual(["Anki/Fermate/Linear Algebra.md"])
    const result = await applyPlan(b, plan)
    expect(result.reviews).toBe(1)

    const fronts = (v: Vault) => v.cards().filter((c) => c.variant === "f" && (c.course === "Linear Algebra" || c.path.startsWith("Anki/"))).map((c) => c.front).sort()
    expect(fronts(b)).toEqual(fronts(a))
    expect(b.state(graded.key)?.history.map((h) => h.rating)).toEqual([4])

    expect((await applyPlan(b, importApkg(bytes))).skipped).toEqual(["Anki/Fermate/Linear Algebra.md"])
  } finally {
    await a.close()
    await b.close()
    rmSync(src, { recursive: true, force: true })
    rmSync(dst, { recursive: true, force: true })
  }
})
