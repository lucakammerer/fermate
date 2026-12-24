import { blockTempIds } from "./cards"
import { type Block, isCodeItem, parseBlocks, splitLines, stripEol } from "./markdown"

export class EncodingError extends Error {
  constructor(path: string) {
    super(`${path} is not valid UTF-8, so Gyrus cannot change it. Save it as UTF-8 first.`)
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

export function insertBlockId(source: string, b: Block, id: string): string {
  const text = source.slice(b.start, b.end)
  const at = b.start + stripEol(isCodeItem(b) ? splitLines(text)[0] : text).length
  return `${source.slice(0, at)} ^${id}${source.slice(at)}`
}

export function findBlockById(source: string, id: string): Block | undefined {
  return parseBlocks(source).find((b) => b.id === id)
}

export function replaceBlockText(source: string, b: Block, text: string): string {
  const marker = b.marker.replace(/\S$/, "$& ")
  const pad = b.kind === "item" ? marker.replace(/[^\t]/g, " ") : ""
  const body = text
    .replace(/\r?\n$/, "")
    .split(/\r?\n/)
    .map((l, i) => (i === 0 ? l : `${pad}${l}`))
    .join(lineEnding(source))
  const head = `${source.slice(0, b.start)}${marker}${body}`
  const tail = source.slice(b.start + stripEol(source.slice(b.start, b.end)).length)
  if (!b.id) return head + tail
  const findHolder = (s: string) => parseBlocks(s).find((h) => h.start >= b.start && h.start < head.length && (h.kind === "item" || h.kind === "paragraph" || h.kind === "heading"))
  let replaced = head + tail
  let holder = findHolder(replaced)
  if (holder && holder.end > replaced.length - (source.length - b.end)) {
    // The next line continues the new block, an empty line keeps it apart.
    replaced = head + lineEnding(source) + tail
    holder = findHolder(replaced)
  }
  if (holder) return insertBlockId(replaced, holder, b.id)
  return `${head}${body && lineEnding(source)} ^${b.id}${tail}`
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
