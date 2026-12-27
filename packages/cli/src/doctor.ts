import { readFileSync } from "node:fs"
import { join } from "node:path"
import { isUndo } from "@gyrus/core"
import type { Vault } from "@gyrus/core/node"

export interface Finding {
  level: "error" | "warn" | "info"
  message: string
}

export function doctor(vault: Vault): Finding[] {
  const out: Finding[] = []
  const files = vault.files()
  const notes = files.filter((f) => f.kind === "note")
  const cards = vault.cards()
  out.push({ level: "info", message: `${notes.length} notes, ${files.length - notes.length} other files, ${cards.length} cards, ${vault.courses.length} courses` })

  const seen = new Map<string, string>()
  for (const n of notes) {
    const text = readFileSync(join(vault.root, n.path), "utf8")
    for (const m of text.matchAll(/[ \t]\^([A-Za-z0-9-]+)[ \t]*(?=\r?\n|$)/g)) {
      const prev = seen.get(m[1])
      if (prev) out.push({ level: "error", message: `Duplicate block id ^${m[1]} in ${prev} and ${n.path}` })
      else seen.set(m[1], n.path)
    }
  }

  const fresh = cards.filter((c) => !c.blockId).length
  if (fresh) out.push({ level: "info", message: `${fresh} cards have no id yet, ids are added on first review` })

  const keys = new Set(cards.map((c) => c.key))
  const orphans = new Set(vault.reviewEntries().filter((e) => !isUndo(e) && !keys.has(e.key)).map((e) => (isUndo(e) ? "" : e.key)))
  if (orphans.size) out.push({ level: "warn", message: `${orphans.size} reviewed cards no longer exist in the vault` })

  for (const n of notes) {
    for (const l of linksOf(vault, n.path)) {
      if (!vault.resolve(l, n.path)) out.push({ level: "warn", message: `Broken link [[${l}]] in ${n.path}` })
    }
  }
  for (const c of vault.courses) {
    if (!c.exam) out.push({ level: "info", message: `Course "${c.title}" has no exam date` })
  }
  return out
}

function linksOf(vault: Vault, path: string): string[] {
  const text = readFileSync(join(vault.root, path), "utf8").replace(/```[\s\S]*?```/g, "")
  return [...text.matchAll(/!?\[\[([^\]|#\n]*?)(?:#[^\]|\n]*)?(?:\\?\|[^\]\n]*)?\]\]/g)].map((m) => m[1].trim()).filter(Boolean)
}
