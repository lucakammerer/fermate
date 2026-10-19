import { blockTempIds } from "./cards"
import { type Block, parseBlocks, splitLines, stripEol } from "./markdown"

export function newBlockId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  return `g-${[...bytes].map((b) => (b % 36).toString(36)).join("")}`
}

function lastLineEnd(source: string, b: Block): number {
  let end = b.end
  if (source[end - 1] === "\n") end--
  if (source[end - 1] === "\r") end--
  return end
}

export function insertBlockId(source: string, b: Block, id: string): string {
  const at = lastLineEnd(source, b)
  return `${source.slice(0, at)} ^${id}${source.slice(at)}`
}

export function findBlockById(source: string, id: string): Block | undefined {
  return parseBlocks(source).find((b) => b.id === id)
}

export function replaceBlockText(source: string, b: Block, text: string): string {
  const lines = splitLines(source.slice(b.start, b.end))
  const eol = lines[lines.length - 1].endsWith("\r\n") ? "\r\n" : lines[lines.length - 1].endsWith("\n") ? "\n" : ""
  const first = stripEol(lines[0])
  const prefix = b.kind === "item" || b.kind === "heading" ? first.slice(0, b.marker.length) : ""
  const pad = b.kind === "item" ? b.marker.replace(/[^\t]/g, " ") : ""
  const body = text
    .replace(/\r?\n$/, "")
    .split(/\r?\n/)
    .map((l, i) => (i === 0 ? l : `${pad}${l}`))
    .join(lineEnding(source))
  const id = b.id ? ` ^${b.id}` : ""
  return `${source.slice(0, b.start)}${prefix}${body}${id}${eol}${source.slice(b.end)}`
}

export function lineEnding(source: string): string {
  return source.includes("\r\n") ? "\r\n" : "\n"
}

export function assignIds(path: string, source: string, tempIds: string[]): { source: string; ids: Map<string, string> } {
  const ids = new Map<string, string>()
  let out = source
  const blocks = parseBlocks(source)
  const temps = blockTempIds(path, source, blocks)
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]
    if (b.id) continue
    const temp = temps[i]
    if (!tempIds.includes(temp)) continue
    const id = newBlockId()
    out = insertBlockId(out, b, id)
    ids.set(temp, id)
  }
  return { source: out, ids }
}
