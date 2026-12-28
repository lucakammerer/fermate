import { parseFrontmatter } from "@gyrus/core"
import { yaml } from "./drafts"

/** What stands above the text of a note, without the lines around it. */
const BLOCK = /^---\n((?:[^\n]*\n)*?)(?:---|\.\.\.)(?=\n|$)/

export function propertiesOf(text: string): Record<string, unknown> {
  const block = BLOCK.exec(text)
  return block ? parseFrontmatter(block[0]) : {}
}

/** The note with other values. One that is undefined or an empty list goes, all other lines stay as they are. */
export function withProperties(text: string, values: Record<string, string[] | number | undefined>): string {
  const block = BLOCK.exec(text)
  const lines = block ? block[1].split("\n").slice(0, -1) : []
  for (const [key, value] of Object.entries(values)) {
    const now = value === undefined || (Array.isArray(value) && !value.length) ? [] : [`${key}: ${Array.isArray(value) ? `[${value.map(yaml).join(", ")}]` : value}`]
    const at = lines.findIndex((l) => l.startsWith(`${key}:`))
    let end = at + 1
    // A list can have a line for each of its values.
    while (at >= 0 && /^(\s+\S|-\s)/.test(lines[end] ?? "")) end++
    if (at < 0) lines.push(...now)
    else lines.splice(at, end - at, ...now)
  }
  const rest = block ? text.slice(block[0].length) : `\n${text}`
  return lines.length ? `---\n${lines.join("\n")}\n---${rest}` : rest.slice(1)
}
