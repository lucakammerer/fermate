import { type Block, type ParsedNote, children, isCodeItem, maskInline, parseNote } from "./markdown"

export type CardKind = "basic" | "concept" | "descriptor" | "cloze" | "list"

export interface Card {
  key: string
  blockId?: string
  tempId: string
  variant: string
  path: string
  line: number
  kind: CardKind
  front: string
  back: string
  context: string
}

const DELIMS = [">>1.", "<><", ">>>", "<<<", ":::", ";;;", "<>", ">>", "<<", "::", ";;"] as const
type Delim = (typeof DELIMS)[number]

export const CLOZE_BLANK = "<mark class=\"cloze\">[…]</mark>"

export function hashString(s: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

interface Cloze {
  start: number
  end: number
  num?: string
  inner: string
}

function clozes(text: string): Cloze[] {
  return [...maskInline(text).matchAll(/\{\{[\s\S]*?\}\}/g)].map((m) => {
    const raw = /^\{\{(?:c(\d+)::)?([\s\S]*?)\}\}$/.exec(text.slice(m.index!, m.index! + m[0].length))!
    return { start: m.index!, end: m.index! + m[0].length, num: raw[1], inner: raw[2] }
  })
}

/** Equal blocks are numbered. The ids stay the same when a block gets a permanent one, so a queue from before still finds every card. */
export function blockTempIds(path: string, source: string, blocks: Block[]): string[] {
  const seen = new Map<string, number>()
  return blocks.map((b) => {
    const text = source.slice(b.start, b.end)
    const slice = b.id ? text.replace(` ^${b.id}`, "") : text
    const n = seen.get(slice) ?? 0
    seen.set(slice, n + 1)
    return `h-${hashString(`${path}\n${slice}${n ? `\n${n}` : ""}`)}`
  })
}

export function findDelimiter(text: string): { delim: Delim; index: number } | undefined {
  const masked = maskInline(text).replace(/\{\{[\s\S]*?\}\}/g, (m) => "\u0001".repeat(m.length))
  for (let i = 0; i < masked.length; i++) {
    for (const d of DELIMS) if (masked.startsWith(d, i)) return { delim: d, index: i }
  }
  return undefined
}

export function hasCloze(text: string): boolean {
  const masked = maskInline(text)
  return /\{\{[\s\S]+?\}\}/.test(masked)
}

function childAnswer(note: ParsedNote, idx: number, ordered: boolean): string {
  return children(note.blocks, idx)
    .map((c, n) => {
      const bullet = ordered ? `${n + 1}. ` : "- "
      return bullet + note.blocks[c].text.trim().replace(/\n/g, `\n${" ".repeat(bullet.length)}`)
    })
    .join("\n")
}

function contextOf(note: ParsedNote, b: Block): string {
  const parts: string[] = []
  let p = b.parent
  while (p >= 0) {
    const t = frontOf(note.blocks[p])
    if (t) parts.unshift(t)
    p = note.blocks[p].parent
  }
  if (!parts.length || parts[0] !== note.title) parts.unshift(note.title)
  return parts.join(" › ")
}

function frontOf(b: Block): string {
  if (isCodeItem(b)) return ""
  const d = findDelimiter(b.text)
  const s = d ? b.text.slice(0, d.index).trim() : b.text
  return clozes(s).reduceRight((out, c) => out.slice(0, c.start) + c.inner + out.slice(c.end), s).trim()
}

export const isTemplate = (path: string) => /^templates\//i.test(path)

export function cardsFromNote(path: string, note: ParsedNote, source: string): Card[] {
  const out: Card[] = []
  if (isTemplate(path)) return out
  const temps = blockTempIds(path, source, note.blocks)
  note.blocks.forEach((b, idx) => {
    if ((b.kind !== "item" && b.kind !== "paragraph" && b.kind !== "heading") || isCodeItem(b)) return
    const text = b.text
    const tempId = temps[idx]
    const base = { blockId: b.id, tempId, path, line: b.line, context: contextOf(note, b) }
    const add = (variant: string, kind: CardKind, front: string, back: string) => {
      if (!front.trim() || !back.trim()) return
      out.push({ ...base, key: `${b.id ?? tempId}:${variant}`, variant, kind, front: front.trim(), back: back.trim() })
    }

    const cz = clozes(text)
    if (cz.length) {
      let n = 0
      const ids = cz.map((c) => c.num ?? `${++n}`)
      for (const g of new Set(ids)) {
        const render = (hide: boolean) => {
          let outText = ""
          let at = 0
          cz.forEach((c, i) => {
            outText += text.slice(at, c.start)
            outText += ids[i] !== g ? c.inner : hide ? CLOZE_BLANK : `<mark class="cloze">${c.inner}</mark>`
            at = c.end
          })
          return outText + text.slice(at)
        }
        add(`c${g}`, "cloze", render(true), render(false))
      }
      return
    }

    const found = findDelimiter(text)
    if (!found) return
    const { delim, index } = found
    const front = text.slice(0, index).trim()
    let back = text.slice(index + delim.length).trim()
    const multi = delim.length === 3 && delim !== ">>1."
    if (delim === ">>1.") back = childAnswer(note, idx, true)
    else if (multi || !back) back = back || childAnswer(note, idx, false)

    const head = delim.slice(0, 2)
    if (delim === ">>1.") add("f", "list", front, back)
    else if (head === ">>") add("f", "basic", front, back)
    else if (head === "<<") add("b", "basic", back, front)
    else if (head === "<>") {
      add("f", "basic", front, back)
      add("b", "basic", back, front)
    } else if (head === "::") {
      add("f", "concept", front, back)
      add("b", "concept", back, front)
    } else if (head === ";;") {
      const parent = b.parent >= 0 ? frontOf(note.blocks[b.parent]) : note.title
      add("f", "descriptor", `${parent} › ${front}`, back)
    }
  })
  return out
}

export function parseCards(path: string, source: string): Card[] {
  return cardsFromNote(path, parseNote(path, source), source)
}
