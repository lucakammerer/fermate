import type { ImportPlan } from "@gyrus/core/node"
import { importLogseq } from "./logseq"
import { importMarkdown } from "./markdown"
import { importNotion } from "./notion"
import { importRemnote } from "./remnote"
import { type Source, readSource } from "./source"

export { importLogseq, importMarkdown, importNotion, importRemnote, readSource }

export const IMPORTERS: Record<string, (src: Source, into?: string) => ImportPlan> = {
  remnote: importRemnote,
  logseq: importLogseq,
  notion: importNotion,
  markdown: (src, into) => importMarkdown(src, into ?? "Imported"),
}
