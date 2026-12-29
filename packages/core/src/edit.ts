import { cardsFromNote } from "./cards"
import { type Block, isCodeItem, parseBlocks, parseNote, splitLines, stripEol } from "./markdown"

export class EncodingError extends Error {
  constructor(path: string) {
    super(`${path} is not valid UTF-8, so it cannot be changed. Save it as UTF-8 first.`)
  }
}

/** Decodes a note that is about to be edited. Invalid bytes would come back as U+FFFD, so they are an error. */
export function decodeNote(path: string, bytes: ArrayBuffer | Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new EncodingError(path)
  }
}

export function newBlockId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  return `g-${[...bytes].map((b) => (b % 36).toString(36)).join("")}`
}

/** The end of the block without its line ending, or of the line with the fence if it is code in a list item. */
function idPlace(source: string, b: Block): number {
  const text = source.slice(b.start, b.end)
  return b.start + stripEol(isCodeItem(b) ? splitLines(text)[0] : text).length
}

export function insertBlockId(source: string, b: Block, id: string): string {
  const at = idPlace(source, b)
  return `${source.slice(0, at)} ^${id}${source.slice(at)}`
}

export function findBlockById(source: string, id: string): Block | undefined {
  return parseBlocks(source).find((b) => b.id === id)
}

export function replaceBlockText(source: string, b: Block, text: string): string {
  const marker = b.marker.replace(/\S$/, "$& ")
  const eol = lineEnding(source)
  const pad = b.kind === "item" ? marker.replace(/[^\t]/g, " ") : ""
  const body = text
    .replace(/\r?\n$/, "")
    .split(/\r?\n/)
    .map((l, i) => (i === 0 ? l : `${pad}${l}`))
    .join(eol)
  const head = source.slice(0, b.start)
  const tail = source.slice(b.start + stripEol(source.slice(b.start, b.end)).length)
  // Below an empty line, as only the first line of a note starts its properties.
  let block = `\n${marker}${body}`
  if (!b.id) return head + block.slice(1) + tail
  const holder = parseBlocks(block).find((h) => h.kind === "item" || h.kind === "paragraph" || h.kind === "heading")
  block = (holder ? insertBlockId(block, holder, b.id) : `${block}${body && eol} ^${b.id}`).slice(1)
  let replaced = head + block + tail
  if (!body) return replaced
  // The new block can continue the one above, and the next line the new block. An empty line keeps them apart.
  for (const [above, below] of [["", ""], ["", eol], [eol, ""], [eol, eol]]) {
    replaced = head + above + block + below + tail
    const start = head.length + above.length
    const end = replaced.length - (source.length - b.end)
    const isHolder = (h: Block) => h.id === b.id && h.end <= end && (holder ? h.start === start + holder.start - 1 : h.start >= start)
    if (parseBlocks(replaced).some(isHolder)) break
  }
  return replaced
}

export function lineEnding(source: string): string {
  return source.includes("\r\n") ? "\r\n" : "\n"
}

export function assignIds(path: string, source: string, tempIds: string[]): { source: string; ids: Map<string, string> } {
  const ids = new Map<string, string>()
  const wanted = new Set(tempIds)
  const note = parseNote(path, source)
  const temps = new Map(cardsFromNote(path, note).map((c) => [c.line, c.tempId]))
  let out = ""
  let at = 0
  for (const b of note.blocks) {
    const temp = temps.get(b.line)
    if (b.id || b.kind === "blank" || !temp || !wanted.has(temp)) continue
    const id = newBlockId()
    const place = idPlace(source, b)
    out += `${source.slice(at, place)} ^${id}`
    at = place
    ids.set(temp, id)
  }
  return { source: out + source.slice(at), ids }
}
