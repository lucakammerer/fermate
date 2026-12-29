import { type Block, type ParsedNote, children, clozeSpans, isCodeItem, maskClozes, maskInline, parseNote, shortened } from "./markdown"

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
/** Every cloze has the text around it. This is enough for a page of text with a hundred of them. */
const MAX_CLOZE_TEXT = 1_000_000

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
  if (!text.includes("{{")) return []
  return clozeSpans(maskInline(text)).map((m) => {
    const end = m.index + m[0].length
    const raw = /^\{\{(?:c(\d+)::)?([\s\S]*?)\}\}$/.exec(text.slice(m.index, end))!
    return { start: m.index, end, num: raw[1], inner: raw[2] }
  })
}

function replaceClozes(text: string, clozes: Cloze[], by: (c: Cloze, i: number) => string): string {
  let at = 0
  const parts = clozes.map((c, i) => {
    const before = text.slice(at, c.start)
    at = c.end
    return before + by(c, i)
  })
  return parts.join("") + text.slice(at)
}

function count(items: string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const x of items) counts.set(x, (counts.get(x) ?? 0) + 1)
  return counts
}

/**
 * Ids by line for blocks without one. They stay the same when a block gets a permanent one, so a queue from before still finds every card.
 * Blocks with the same text are told apart by what not all of them show, and numbered if that is the same too. How many there are
 * is part of the id: with one more or less, nobody can say which one a number meant.
 */
function tempIds(path: string, note: ParsedNote, cards: Card[], fronts: string[]): Map<number, string> {
  const blocks = new Map(note.blocks.map((b) => [b.line, b]))
  const groups = new Map<string, Card[]>()
  cards.forEach((c, i) => {
    if (c.line === cards[i - 1]?.line) return
    const text = blocks.get(c.line)!.text.trim()
    if (!groups.get(text)?.push(c)) groups.set(text, [c])
  })
  const ids = new Map<number, string>()
  for (const [text, group] of groups) {
    const parts = group.map((c) => (group.length > 1 ? [...new Set([...above(note, blocks.get(c.line)!, fronts), c.front, c.back])] : []))
    const showing = count(parts.flat())
    const looks = parts.map((shown) => [text, ...shown.filter((part) => showing.get(part) !== group.length)].join("\0"))
    const alike = count(looks)
    const seen = new Map<string, number>()
    looks.forEach((look, i) => {
      const n = seen.get(look) ?? 0
      seen.set(look, n + 1)
      ids.set(group[i].line, `h-${hashString([path, look, n, alike.get(look), group.length].join("\0"))}`)
    })
  }
  return ids
}

export function findDelimiter(text: string): { delim: Delim; index: number } | undefined {
  if (!DELIMS.some((d) => text.includes(d))) return undefined
  const masked = maskClozes(maskInline(text))
  for (let i = 0; i < masked.length; i++) {
    for (const d of DELIMS) if (masked.startsWith(d, i)) return { delim: d, index: i }
  }
  return undefined
}

export function hasCloze(text: string): boolean {
  const masked = maskInline(text)
  const open = masked.indexOf("{{")
  return open >= 0 && masked.includes("}}", open + 3)
}

function childAnswer(note: ParsedNote, idx: number, ordered: boolean): string {
  return children(note.blocks, idx)
    .map((c, n) => {
      const bullet = ordered ? `${n + 1}. ` : "- "
      return bullet + note.blocks[c].text.trim().replace(/\n/g, `\n${" ".repeat(bullet.length)}`)
    })
    .join("\n")
}

/** The fronts of the blocks above, outermost first. */
function above(note: ParsedNote, b: Block, fronts: string[]): string[] {
  const parts: string[] = []
  for (let p = b.parent; p >= 0; p = note.blocks[p].parent) if (fronts[p]) parts.unshift(fronts[p])
  return parts
}

function contextOf(note: ParsedNote, b: Block, fronts: string[]): string {
  const parts = above(note, b, fronts)
  return (parts[0] === note.title ? parts : [note.title, ...parts]).join(" › ")
}

function frontOf(b: Block): string {
  if (isCodeItem(b)) return ""
  const d = findDelimiter(b.text)
  const s = d ? b.text.slice(0, d.index).trim() : b.text
  return shortened(replaceClozes(s, clozes(s), (c) => c.inner).trim())
}

export const isTemplate = (path: string) => /^templates\//i.test(path)

export function cardsFromNote(path: string, note: ParsedNote): Card[] {
  const out: Card[] = []
  if (isTemplate(path)) return out
  // Of the blocks that have others below them.
  const fronts: string[] = []
  for (const { parent } of note.blocks) if (parent >= 0) fronts[parent] ??= frontOf(note.blocks[parent])
  note.blocks.forEach((b, idx) => {
    if ((b.kind !== "item" && b.kind !== "paragraph" && b.kind !== "heading") || isCodeItem(b)) return
    const text = b.text
    const base = { blockId: b.id, path, line: b.line }
    const add = (variant: string, kind: CardKind, front: string, back: string) => {
      if (!front.trim() || !back.trim()) return
      out.push({ ...base, key: "", tempId: "", variant, kind, front: front.trim(), back: back.trim(), context: contextOf(note, b, fronts) })
    }

    const cz = clozes(text)
    if (cz.length) {
      let n = 0
      const ids = cz.map((c) => c.num ?? `${++n}`)
      for (const g of [...new Set(ids)].slice(0, Math.max(1, Math.floor(MAX_CLOZE_TEXT / text.length)))) {
        const render = (hide: boolean) => replaceClozes(text, cz, (c, i) => (ids[i] !== g ? c.inner : hide ? CLOZE_BLANK : `<mark class="cloze">${c.inner}</mark>`))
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
      const parent = b.parent >= 0 ? fronts[b.parent] : note.title
      add("f", "descriptor", `${parent} › ${front}`, back)
    }
  })
  const temps = tempIds(path, note, out, fronts)
  for (const c of out) {
    c.tempId = temps.get(c.line)!
    c.key = `${c.blockId ?? c.tempId}:${c.variant}`
  }
  return out
}

export function parseCards(path: string, source: string): Card[] {
  return cardsFromNote(path, parseNote(path, source))
}
