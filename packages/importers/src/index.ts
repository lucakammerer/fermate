import type { ImportPlan } from "@fermate/core/node"
import { importLogseq } from "./logseq"
import { importMarkdown } from "./markdown"
import { importNotion } from "./notion"
import { importRemnote } from "./remnote"
import { type Source, readSource } from "./source"

export { readSource }

type Importer = (src: Source, into?: string) => ImportPlan

const complete =
  (importer: Importer): Importer =>
  (src, into) => {
    const plan = importer(src, into)
    plan.warnings.push(...(src.skipped ?? []).map((file) => `Skipped ${file}`))
    if (!src.size) plan.warnings.push("No files found")
    return plan
  }

export const IMPORTERS: Record<string, Importer> = {
  remnote: complete(importRemnote),
  logseq: complete(importLogseq),
  notion: complete(importNotion),
  markdown: complete((src, into) => importMarkdown(src, into ?? "Imported")),
}
