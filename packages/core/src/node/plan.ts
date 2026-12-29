import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Review } from "../schedule"
import { writeNew } from "./fs"
import type { Vault } from "./vault"

/** Other programs wait while files are written, and give up after a minute. */
const FILES_PER_LOCK = 100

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

interface Step {
  path: string
  target: string
  action: "write" | "rename" | "skip"
}

/** Undefined if the place is free, null if what is there is no file that can be read. */
function onDisk(full: string): Uint8Array | null | undefined {
  if (!lstatSync(full, { throwIfNoEntry: false })) return undefined
  try {
    return readFileSync(full)
  } catch {
    return null
  }
}

/** The first place for a file that is free or has the same content. `planned` are the files that a dry run would have written before. */
function place(vault: Vault, file: PlannedFile, planned?: Map<string, Uint8Array>): Step {
  const path = vault.canonical(file.path)
  vault.expectFolders(path)
  const content = Buffer.from(file.content as string)
  for (let i = 0; ; i++) {
    const target = i ? path.replace(/(\.[^./]+)?$/, ` (imported${i > 1 ? ` ${i}` : ""})$1`) : path
    const there = planned?.get(target) ?? onDisk(join(vault.root, target))
    if (there && content.equals(there)) return { path, target, action: "skip" }
    if (there !== undefined) continue
    planned?.set(target, content)
    return { path, target, action: i ? "rename" : "write" }
  }
}

export function resolvePlan(vault: Vault, plan: ImportPlan): Step[] {
  const planned = new Map<string, Uint8Array>()
  return plan.files.map((f) => place(vault, f, planned))
}

export async function applyPlan(vault: Vault, plan: ImportPlan): Promise<ApplyResult> {
  // An invalid path stops the plan before anything is written.
  for (const f of plan.files) vault.expectFolders(vault.canonical(f.path))
  const result: ApplyResult = { written: [], renamed: [], skipped: [], reviews: 0 }
  const write = (files: PlannedFile[], targets: string[]) => {
    for (const f of files) {
      let step: Step
      // Programs that do not know the lock can take a place until the last moment.
      do step = place(vault, f)
      while (step.action !== "skip" && !writeNew(join(vault.root, step.target), f.content))
      const { path, target, action } = step
      if (action === "skip") {
        result.skipped.push(path)
        continue
      }
      if (action === "rename") result.renamed.push({ from: path, to: target })
      else result.written.push(path)
      targets.push(target)
    }
  }
  for (let i = 0; i < plan.files.length; i += FILES_PER_LOCK) {
    let error: unknown
    await vault.changeFiles(() => {
      const targets: string[] = []
      try {
        write(plan.files.slice(i, i + FILES_PER_LOCK), targets)
      } catch (e) {
        // The index still has to learn of the files before.
        error = e
      }
      return targets
    })
    if (error) throw error
  }
  result.reviews = await vault.importReviews(plan.reviews)
  return result
}
