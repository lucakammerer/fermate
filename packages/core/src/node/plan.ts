import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Review } from "../schedule"
import { atomicWrite } from "./fs"
import type { Vault } from "./vault"

export interface PlannedFile {
  path: string
  content: string | Uint8Array
}

export interface ImportPlan {
  files: PlannedFile[]
  reviews: Review[]
  warnings: string[]
}

export interface ApplyResult {
  written: string[]
  renamed: { from: string; to: string }[]
  skipped: string[]
  reviews: number
}

export const emptyPlan = (): ImportPlan => ({ files: [], reviews: [], warnings: [] })

const same = (a: string | Uint8Array, b: Buffer) => Buffer.from(typeof a === "string" ? Buffer.from(a, "utf8") : a).equals(b)

function freePath(root: string, path: string, taken: Set<string>): string {
  const dot = path.lastIndexOf(".")
  const [stem, ext] = dot > path.lastIndexOf("/") ? [path.slice(0, dot), path.slice(dot)] : [path, ""]
  for (let i = 1; ; i++) {
    const p = `${stem} (imported${i > 1 ? ` ${i}` : ""})${ext}`
    if (!existsSync(join(root, p)) && !taken.has(p)) return p
  }
}

export function resolvePlan(vault: Vault, plan: ImportPlan): { path: string; target: string; action: "write" | "rename" | "skip" }[] {
  const taken = new Set<string>()
  return plan.files.map((f) => {
    vault.abs(f.path)
    const full = join(vault.root, f.path)
    if (!existsSync(full) && !taken.has(f.path)) {
      taken.add(f.path)
      return { path: f.path, target: f.path, action: "write" as const }
    }
    if (existsSync(full) && same(f.content, readFileSync(full))) return { path: f.path, target: f.path, action: "skip" as const }
    const target = freePath(vault.root, f.path, taken)
    taken.add(target)
    return { path: f.path, target, action: "rename" as const }
  })
}

export function applyPlan(vault: Vault, plan: ImportPlan): ApplyResult {
  const result: ApplyResult = { written: [], renamed: [], skipped: [], reviews: 0 }
  resolvePlan(vault, plan).forEach((r, i) => {
    if (r.action === "skip") return result.skipped.push(r.path)
    atomicWrite(join(vault.root, r.target), plan.files[i].content)
    if (r.action === "rename") result.renamed.push({ from: r.path, to: r.target })
    else result.written.push(r.path)
  })
  vault.sync()
  result.reviews = vault.importReviews(plan.reviews)
  return result
}
