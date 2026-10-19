import { type Block, type ParsedNote, children, maskInline, parseNote } from "./markdown"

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

const CLOZE = /\{\{(?:c(\d+)::)?([\s\S]*?)\}\}/g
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
    .map((c, n) => `${ordered ? `${n + 1}.` : "-"} ${note.blocks[c].text.trim()}`)
    .join("\n")
}

function contextOf(note: ParsedNote, b: Block): string {
  const parts: string[] = []
  let p = b.parent
  while (p >= 0) {
    const t = stripCardSyntax(note.blocks[p].text).trim()
    if (t) parts.unshift(t)
    p = note.blocks[p].parent
  }
  if (!parts.length || parts[0] !== note.title) parts.unshift(note.title)
  return parts.join(" › ")
}

export function stripCardSyntax(text: string): string {
  const d = findDelimiter(text)
  const s = d ? text.slice(0, d.index).trim() : text
  return s.replace(CLOZE, (_m, _n, inner: string) => inner)
}

export function cardsFromNote(path: string, note: ParsedNote, source: string): Card[] {
  const out: Card[] = []
  note.blocks.forEach((b, idx) => {
    if (b.kind !== "item" && b.kind !== "paragraph" && b.kind !== "heading") return
    const text = b.text
    const tempId = `h-${hashString(`${path}\n${source.slice(b.start, b.end)}`)}`
    const base = { blockId: b.id, tempId, path, line: b.line, context: contextOf(note, b) }
    const add = (variant: string, kind: CardKind, front: string, back: string) => {
      if (!front.trim() || !back.trim()) return
      out.push({ ...base, key: `${b.id ?? tempId}:${variant}`, variant, kind, front: front.trim(), back: back.trim() })
    }

    if (hasCloze(text)) {
      const groups = new Map<string, true>()
      let n = 0
      for (const m of text.matchAll(CLOZE)) groups.set(m[1] ?? `${++n}`, true)
      for (const g of groups.keys()) {
        let k = 0
        const render = (hide: boolean) =>
          text.replace(CLOZE, (_m, num: string | undefined, inner: string) => {
            const id = num ?? `${++k}`
            if (id !== g) return inner
            return hide ? CLOZE_BLANK : `<mark class="cloze">${inner}</mark>`
          })
        const front = render(true)
        k = 0
        add(`c${g}`, "cloze", front, render(false))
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
      const parent = b.parent >= 0 ? stripCardSyntax(note.blocks[b.parent].text).trim() : note.title
      add("f", "descriptor", `${parent} › ${front}`, back)
    }
  })
  return out
}

export function parseCards(path: string, source: string): Card[] {
  return cardsFromNote(path, parseNote(path, source), source)
}
