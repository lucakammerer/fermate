import { APP_NAME, join2 } from "@fermate/core"
import { type ImportPlan, emptyPlan } from "@fermate/core/node"
import type { Source } from "./source"

export function importMarkdown(src: Source, into = ""): ImportPlan {
  const plan = emptyPlan()
  for (const [path, data] of src) {
    // Fermate hides names that start with a dot. All others stay, because links use them.
    const visible = path.replace(/(^|\/)\./g, "$1-")
    if (visible !== path) plan.warnings.push(`${path} becomes ${visible}, because ${APP_NAME} hides names that start with a dot.`)
    plan.files.push({ path: join2(into, visible.replace(/\.markdown$/i, ".md")), content: data })
  }
  return plan
}
