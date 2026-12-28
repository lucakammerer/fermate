import { parseFrontmatter } from "@fermate/core"
import { yaml } from "./drafts"

/** What stands above the text of a note, without the lines around it. */
const BLOCK = /^---\n((?:[^\n]*\n)*?)(?:---|\.\.\.)(?=\n|$)/

export function propertiesOf(text: string): Record<string, unknown> {
  const block = BLOCK.exec(text)
  return block ? parseFrontmatter(block[0]) : {}
}

/**
 * The note with other values. One that is undefined or an empty list goes, all other lines stay as they are.
 * Null if the block is written in a way that this cannot change without losing something.
 */
export function withProperties(text: string, values: Record<string, string[] | number | undefined>): string | null {
  const block = BLOCK.exec(text)
  const lines = block ? block[1].split("\n").slice(0, -1) : []
  const wanted = propertiesOf(text)
  if (!Object.keys(wanted).length && lines.some((l) => /^\s*[^\s#]/.test(l))) return null
  for (const [key, value] of Object.entries(values)) {
    const gone = value === undefined || (Array.isArray(value) && !value.length)
    if (gone) delete wanted[key]
    else wanted[key] = value
    const now = gone ? [] : [`${key}: ${Array.isArray(value) ? `[${value.map(yaml).join(", ")}]` : value}`]
    const at = lines.findIndex((l) => l.startsWith(`${key}:`))
    let end = at + 1
    // A list can have a line for each of its values.
    while (at >= 0 && /^(\s+\S|-\s)/.test(lines[end] ?? "")) end++
    if (at < 0) lines.push(...now)
    else lines.splice(at, end - at, ...now)
  }
  const rest = block ? text.slice(block[0].length) : `\n${text}`
  const changed = lines.length ? `---\n${lines.join("\n")}\n---${rest}` : rest.slice(1)
  // YAML has more forms than the lines above know, so what stands there now is read again.
  const found = lines.length ? propertiesOf(changed) : {}
  const same = [...new Set([...Object.keys(wanted), ...Object.keys(found)])].every((key) => JSON.stringify(found[key]) === JSON.stringify(wanted[key]))
  return same ? changed : null
}
