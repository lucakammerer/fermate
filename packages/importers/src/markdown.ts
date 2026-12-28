import { type ImportPlan, emptyPlan } from "@fermate/core/node"
import { type Source, join2 } from "./source"

export function importMarkdown(src: Source, into = ""): ImportPlan {
  const plan = emptyPlan()
  for (const [path, data] of src) {
    if (/^(\.obsidian|\.trash|\.fermate|\.gyrus)\//.test(path)) continue
    plan.files.push({ path: join2(into, path.replace(/\.markdown$/i, ".md")), content: data })
  }
  if (!plan.files.length) plan.warnings.push("No files found")
  return plan
}
