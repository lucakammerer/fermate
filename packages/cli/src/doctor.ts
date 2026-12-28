import { readFileSync } from "node:fs"
import { join } from "node:path"
import { type Link, isUndo, parseNote } from "@fermate/core"
import type { Vault } from "@fermate/core/node"

export interface Finding {
  level: "error" | "warn" | "info"
  message: string
}

export function doctor(vault: Vault): Finding[] {
  const out: Finding[] = []
  const files = vault.files()
  const notes = files.filter((f) => f.kind === "note").map(({ path }) => ({ path, ...parseNote(path, readFileSync(join(vault.root, path), "utf8")) }))
  const cards = vault.cards()
  out.push({ level: "info", message: `${notes.length} notes, ${files.length - notes.length} other files, ${cards.length} cards, ${vault.courses.length} courses` })

  const seen = new Map<string, string>()
  for (const n of notes) {
    for (const { id } of n.blocks) {
      if (!id) continue
      const prev = seen.get(id)
      if (prev) out.push({ level: "error", message: `Duplicate block id ^${id} in ${prev} and ${n.path}` })
      else seen.set(id, n.path)
    }
  }

  const fresh = cards.filter((c) => !c.blockId).length
  if (fresh) out.push({ level: "info", message: `${fresh} cards have no id yet, ids are added on first review` })

  const keys = new Set(cards.map((c) => c.key))
  const orphans = new Set(vault.reviewEntries().filter((e) => !isUndo(e) && !keys.has(e.key)).map((e) => (isUndo(e) ? "" : e.key)))
  if (orphans.size) out.push({ level: "warn", message: `${orphans.size} reviewed cards no longer exist in the vault` })

  for (const n of notes) {
    for (const l of n.links) {
      if (!vault.lead(l.target, n.path, l.isMarkdown) && !isAddress(l)) out.push({ level: "warn", message: `Broken link to ${l.target} in ${n.path}` })
    }
  }
  for (const c of vault.courses) {
    if (!c.exam) out.push({ level: "info", message: `Course "${c.title}" has no exam date` })
  }
  return out
}

/** What begins with the name of a protocol is for other programs. */
const isAddress = ({ target, isMarkdown }: Link) => (isMarkdown ? /^[a-z][a-z0-9+.-]*:/i : /^[a-z][a-z0-9+.-]*:\/\//i).test(target)
