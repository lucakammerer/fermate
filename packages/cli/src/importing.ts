import { parseCards } from "@fermate/core"
import type { ImportPlan, Vault } from "@fermate/core/node"
import { applyPlan, resolvePlan } from "@fermate/core/node"

export async function runPlan(vault: Vault, plan: ImportPlan, apply: boolean): Promise<void> {
  const steps = resolvePlan(vault, plan)
  for (const w of plan.warnings) console.log(`warn   ${w}`)
  for (const s of steps) console.log(`${s.action.padEnd(6)} ${s.target}${s.action === "rename" ? `  (exists: ${s.path})` : ""}`)
  const cards = plan.files.reduce((n, f) => n + (f.path.endsWith(".md") ? parseCards(f.path, Buffer.from(f.content as string).toString()).length : 0), 0)
  console.log(`\n${steps.filter((s) => s.action !== "skip").length} files, ${cards} cards, ${plan.reviews.length} reviews`)
  if (!apply) {
    console.log("Dry run. Nothing was written. Run again with --apply to import.")
    return
  }
  const r = await applyPlan(vault, plan)
  console.log(`Imported: ${r.written.length} written, ${r.renamed.length} renamed, ${r.skipped.length} unchanged, ${r.reviews} reviews added.`)
}
