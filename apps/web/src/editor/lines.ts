import { lineEnding } from "@fermate/core"

const BREAK = /\r\n?|\n/g

/** The editor has `\n` for every line break. Lines that are the same as on the disk keep theirs. */
export function keepLineBreaks(disk: string, doc: string): string {
  if (!disk.includes("\r")) return doc
  const breaks = disk.match(BREAK) ?? []
  const before = disk.split(BREAK)
  const after = doc.split("\n")
  const shorter = Math.min(before.length, after.length)
  let start = 0
  while (start < shorter && before[start] === after[start]) start++
  let end = 0
  while (end < shorter - start && before.at(-1 - end) === after.at(-1 - end)) end++
  const eol = lineEnding(disk)
  const added = after.length - before.length
  const lineBreak = (i: number) => (i < start ? breaks[i] : i >= after.length - end ? breaks[i - added] : undefined) ?? eol
  return after.map((line, i) => (i < after.length - 1 ? line + lineBreak(i) : line)).join("")
}
