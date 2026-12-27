import { parse as parseYaml } from "yaml"

export type BlockKind = "frontmatter" | "heading" | "item" | "paragraph" | "code" | "math" | "table" | "quote" | "blank"

export interface Block {
  kind: BlockKind
  start: number
  end: number
  line: number
  lineCount: number
  indent: number
  level: number
  marker: string
  text: string
  id?: string
  parent: number
}

export interface Link {
  target: string
  embed: boolean
  line: number
}

export interface ParsedNote {
  frontmatter: Record<string, unknown>
  blocks: Block[]
  links: Link[]
  tags: string[]
  title: string
}

const FENCE = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+|$)/
const ITEM = /^([ \t]*)([-*+]|\d+[.)])([ \t]+\[.\])?(?:[ \t]+|$)/
const isOneLineMath = (line: string) => /^\s*\$\$.*\$\$\s*$/.test(line) && line.trim().length > 4
const MATH_OPEN = (line: string) => /^\s*\$\$/.test(line) && !/^\s*\$\$.+?\$\$\s*\S/.test(line)
/** Also with an id after it, so that writing one changes no formula. */
const MATH_END = /\$\$([ \t]+\^[A-Za-z0-9-]+)?\s*$/
/** What no formula has: cards and ids. Double braces after a command, `^`, `_` or another brace are LaTeX, and short ids exponents. */
const TEXT_ONLY = />>|<<|<>|::|;;|\{\{(?<![\\^_}][A-Za-z]*\{\{)[^]*?\}\}|[ \t]\^[A-Za-z0-9-]{4,}[ \t]*$/
const BLOCK_ID = /[ \t]+\^([A-Za-z0-9-]+)[ \t]*$/

export function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

export function stripEol(line: string): string {
  return line.replace(/\r?\n$/, "")
}

export function indentWidth(s: string): number {
  let w = 0
  for (const ch of s) {
    if (ch === "\t") w += 4 - (w % 4)
    else if (ch === " ") w++
    else break
  }
  return w
}

function frontmatterLines(lines: string[]): number {
  if (lines.length < 2 || stripEol(lines[0]) !== "---") return 0
  for (let i = 1; i < lines.length; i++) {
    const l = stripEol(lines[i])
    if (l === "---" || l === "...") return i + 1
  }
  return 0
}

/** The line after the code of a fence, which ends at the latest with the list item it is in. */
function fenceEnd(lines: string[], from: number, fence: string, marker = ""): number {
  const close = new RegExp(`^[ \\t]*${fence[0]}{${fence.length},}[ \\t]*$`)
  const indent = marker ? indentWidth(marker) : -1
  const column = indentWidth(marker.replace(/[^\t]/g, " "))
  for (let i = from + 1; i < lines.length; i++) {
    const l = stripEol(lines[i])
    if (l.trim() !== "" && indentWidth(l) <= indent) return i
    if (indentWidth(l) < column + 4 && close.test(l)) return i + 1
  }
  return lines.length
}

const isTextOnly = (text: string) => TEXT_ONLY.test(text) && TEXT_ONLY.test(maskInline(text))

/** The line that closes the formula that `text`, the end of the line `from`, leaves open. */
function formulaClose(lines: string[], from: number, text: string): number | undefined {
  if (!text.includes("$$")) return undefined
  const line = lines[from]
  const open = maskInline(text).indexOf("$$")
  if (open < 0 || HEADING.test(line) || /^( {0,3}>|\s*\|)/.test(line) || isTextOnly(text.slice(open + 2))) return undefined
  const margin = indentWidth(line) + (ITEM.test(line) ? 1 : 0)
  for (let i = from + 1; i < lines.length; i++) {
    const l = lines[i]
    const isItem = ITEM.test(l)
    const close = l.indexOf("$$")
    if (l.trim() === "" || HEADING.test(l) || FENCE.test(l.replace(ITEM, "")) || (isItem && indentWidth(l) < margin)) return undefined
    if (isTextOnly(close < 0 ? l : l.slice(0, close))) return undefined
    if (close < 0) continue
    // `- y $$` ends a formula, but `- Hotel $$` with more in it is an item.
    const hasMore = !MATH_END.test(l) || indentWidth(lines[i + 1] ?? "") > indentWidth(l)
    return isItem && hasMore ? undefined : i
  }
  return undefined
}

/**
 * For each line the one that closes the last formula that starts in its text, or the line itself.
 * A line with `$$` can close such a formula or open a block. Going up from the end of the note, the
 * reading is chosen that hides fewer cards and ids in blocks and leaves none of them open.
 */
function formulaEnds(lines: string[]): number[] {
  const ends = lines.map((_, i) => i)
  if (!lines.some((l, i) => l.includes("$$") && !MATH_OPEN(l) && formulaClose(lines, i, l))) return ends
  const hidden: number[] = Array(lines.length + 1).fill(0)
  const textFrom = [...hidden]
  const rests: { hidden: number; end: number }[] = []
  let close = lines.length
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    const read = (text: string) => {
      const rest = rests[formulaClose(lines, i, text) ?? -1]
      return rest && rest.hidden <= hidden[i + 1] ? rest : { hidden: hidden[i + 1], end: i }
    }
    textFrom[i] = textFrom[i + 1] + (isTextOnly(line) ? 1 : 0)
    hidden[i] = hidden[i + 1]
    if (!/\$\$|```|~~~/.test(line)) continue
    const marker = ITEM.exec(line)?.[0] ?? ""
    const fence = FENCE.exec(line.slice(marker.length))
    const hide = (end: number, from = i) => textFrom[from] - textFrom[end] + hidden[end]
    // The id of code in a list item is on the line of the fence and stays visible.
    if (fence) hidden[i] = hide(fenceEnd(lines, i, fence[1], marker), i + 1)
    else if (MATH_OPEN(line)) {
      if (!isOneLineMath(line)) hidden[i] = close < lines.length ? hide(close + 1) : hide(close) + 1
    } else {
      const text = read(line)
      hidden[i] = text.hidden
      ends[i] = text.end
    }
    const at = line.indexOf("$$")
    if (at >= 0) rests[i] = read(line.slice(at + 2))
    if (MATH_END.test(line)) close = i
  }
  return ends
}

function dedent(lines: string[]): string[] {
  const margin = lines.reduce((min, l) => (l.trim() === "" ? min : Math.min(min, indentWidth(l))), Infinity)
  return lines.map((l) => " ".repeat(Math.max(0, indentWidth(l) - margin)) + l.replace(/^[ \t]+/, ""))
}

export const isCodeItem = (b: Block) => b.kind === "item" && FENCE.test(b.text)

/** Whether links and tags in it count. */
export const isProse = (b: Block) => !["code", "frontmatter", "blank", "math"].includes(b.kind) && !isCodeItem(b)

/** The block in the note without its id, which other programs can also write in a line of its own. */
export function withoutId(source: string, b: Block): string {
  const block = source.slice(b.start, b.end)
  const text = isCodeItem(b) ? splitLines(block)[0] : isProse(b) ? block : ""
  return text.replace(/[ \t]*(?<!\S)\^[A-Za-z0-9-]+[ \t]*(?=(\r?\n)?$)/, "") + block.slice(text.length)
}

const hasLinks = (b: Block) => isProse(b) || b.kind === "frontmatter"

export function parseBlocks(text: string): Block[] {
  const raw = splitLines(text)
  const lines = raw.map(stripEol)
  const blocks: Block[] = []
  const offsets: number[] = []
  let off = 0
  for (const l of raw) {
    offsets.push(off)
    off += l.length
  }
  offsets.push(off)
  const ends = formulaEnds(lines)

  const push = (kind: BlockKind, from: number, to: number, extra: Partial<Block> = {}) => {
    blocks.push({ kind, start: offsets[from], end: offsets[to], line: from, lineCount: to - from, indent: 0, level: 0, marker: "", text: "", parent: -1, ...extra })
  }

  let i = frontmatterLines(lines)
  if (i > 0) push("frontmatter", 0, i)

  while (i < lines.length) {
    const line = lines[i]
    const from = i
    const fence = FENCE.exec(line)
    if (fence) {
      i = fenceEnd(lines, from, fence[1])
      push("code", from, i)
      continue
    }
    if (MATH_OPEN(line)) {
      i++
      if (!isOneLineMath(line)) {
        while (i < lines.length && !MATH_END.test(lines[i])) i++
        i = Math.min(i + 1, lines.length)
      }
      push("math", from, i)
      continue
    }
    if (line.trim() === "") {
      while (i < lines.length && lines[i].trim() === "") i++
      push("blank", from, i)
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      i++
      push("heading", from, i, { level: heading[1].length, marker: heading[0], text: line.slice(heading[0].length) })
      continue
    }
    const item = ITEM.exec(line)
    if (item) {
      const indent = indentWidth(item[1])
      const text = line.slice(item[0].length)
      const code = FENCE.exec(text)
      if (code) {
        i = fenceEnd(lines, from, code[1], item[0])
        push("item", from, i, { indent, marker: item[0], text: [text, ...dedent(lines.slice(from + 1, i))].join("\n") })
        continue
      }
      i = ends[i] + 1
      while (i < lines.length) {
        const l = lines[i]
        if (l.trim() === "" || ITEM.test(l) || FENCE.test(l) || indentWidth(l) <= indent) break
        i = ends[i] + 1
      }
      push("item", from, i, { indent, marker: item[0], text: [text, ...lines.slice(from + 1, i).map((l) => l.trim())].join("\n") })
      continue
    }
    if (/^ {0,3}>/.test(line)) {
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) i++
      push("quote", from, i, { text: lines.slice(from, i).map((l) => l.replace(/^ {0,3}> ?/, "")).join("\n") })
      continue
    }
    if (/^\s*\|/.test(line)) {
      while (i < lines.length && /^\s*\|/.test(lines[i])) i++
      push("table", from, i, { text: lines.slice(from, i).join("\n") })
      continue
    }
    for (;;) {
      const end = ends[i]
      // The next line is a new block, as after a formula that is a block of its own.
      const isClosed = end > i && lines[end].trim().search(MATH_END) === 0
      i = end + 1
      const l = lines[i] ?? ""
      if (isClosed || l.trim() === "" || FENCE.test(l) || HEADING.test(l) || ITEM.test(l) || /^ {0,3}>/.test(l) || MATH_OPEN(l)) break
    }
    push("paragraph", from, i, { text: lines.slice(from, i).join("\n") })
  }

  const stack: number[] = []
  let heading = -1
  blocks.forEach((b, idx) => {
    if (b.kind === "item" || b.kind === "paragraph" || b.kind === "heading") {
      const code = isCodeItem(b) ? b.text.slice(b.text.split("\n", 1)[0].length) : ""
      const m = BLOCK_ID.exec(b.text.slice(0, b.text.length - code.length))
      if (m) {
        b.id = m[1]
        b.text = b.text.slice(0, m.index) + code
      }
    }
    if (b.kind === "heading") {
      stack.length = 0
      while (heading >= 0 && blocks[heading].level >= b.level) heading = blocks[heading].parent
      b.parent = heading
      heading = idx
      return
    }
    if (b.kind === "blank") return
    if (b.kind !== "item") {
      stack.length = 0
      b.parent = heading
      return
    }
    while (stack.length && blocks[stack[stack.length - 1]].indent >= b.indent) stack.pop()
    b.parent = stack.length ? stack[stack.length - 1] : heading
    stack.push(idx)
  })
  return blocks
}

export function children(blocks: Block[], idx: number): number[] {
  const out: number[] = []
  for (let j = idx + 1; j < blocks.length; j++) {
    const b = blocks[j]
    if (b.kind === "blank") continue
    if (b.kind !== "item" || b.indent <= blocks[idx].indent) break
    if (b.parent === idx) out.push(j)
  }
  return out
}

export function subtreeEnd(blocks: Block[], idx: number): number {
  const root = blocks[idx]
  let end = root.end
  for (let j = idx + 1; j < blocks.length; j++) {
    const b = blocks[j]
    if (b.kind === "blank") continue
    if (root.kind === "item" ? b.kind !== "item" || b.indent <= root.indent : true) break
    end = b.end
  }
  return end
}

const MASK = "\u0001"
const maskWith = (s: string, re: RegExp) => s.replace(re, (m) => MASK.repeat(m.length))

const MATH = /\$\$[\s\S]*?\$\$|\$(?=\S)(?:\\\$|[^$\n])*?\S\$|\$[^\s$]\$/g
const maskCode = (text: string) => maskWith(maskWith(text, /<!--[\s\S]*?-->|%%[\s\S]*?%%/g), /(`+)[\s\S]*?\1/g)

/** The formulas in `$$` that are closed and not empty, but none in quotes and tables. */
export function displayMath(source: string, blocks: Block[]): { start: number; end: number }[] {
  return blocks.flatMap((b) => {
    const text = source.slice(b.start, b.end)
    const isMath = b.kind === "math"
    if (!text.includes("$$") || !(isMath || isProse(b)) || b.kind === "quote" || b.kind === "table") return []
    const found = [...(isMath ? text : maskCode(text)).matchAll(MATH)]
    // What follows the `$$` that closes a block of its own can be text.
    return (isMath ? found.slice(0, 1) : found)
      .filter(([m]) => m.startsWith("$$") && m.slice(2, -2).trim())
      .map((m) => ({ start: b.start + m.index, end: b.start + m.index + m[0].length }))
  })
}

export function maskInline(text: string): string {
  if (!/[`$%<\]]|http/.test(text)) return text
  let s = maskCode(text)
  s = maskWith(s, MATH)
  s = maskWith(s, /!?\[\[[^\]\n]*\]\]/g)
  s = maskWith(s, /\]\([^)\s]*\)/g)
  s = maskWith(s, /<https?:[^>\s]*>|https?:\/\/[^\s)>\]]+/g)
  s = maskWith(s, /<\/?[a-zA-Z][^<>\n]*>/g)
  return s
}

const UNLINKABLE = new RegExp(`\\[[^\\]${MASK}]*${MASK}|#[\\p{L}\\p{N}_/-]+|[ \\t]\\^[A-Za-z0-9-]+\\s*$`, "gu")

/** Also masks the labels of links, tags and the block id in a line from `maskInline`, which a link in them would break. */
export const maskUnlinkable = (masked: string) => maskWith(masked, UNLINKABLE)

const WIKILINK = /(!?)\[\[([^\]|#\n]*)(#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g
const MDLINK = /(!?)\[[^\]\n]*\]\(([^)\s#]+\.md)(?:#[^)\s]*)?\)/g
const TAG = /(^|[\s(])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu

interface FoundLink {
  /** Where its target is in the text. */
  start: number
  end: number
  target: string
  embed: boolean
  isMarkdown: boolean
}

function findLinks(text: string): FoundLink[] {
  const out: FoundLink[] = []
  const code = maskWith(maskWith(text, /(`+)[\s\S]*?\1/g), /<!--[\s\S]*?-->/g)
  for (const m of code.matchAll(WIKILINK)) {
    const start = m.index + m[1].length + 2
    const end = start + m[2].length
    const target = text.slice(start, end).trim()
    if (target) out.push({ start, end, target, embed: m[1] === "!", isMarkdown: false })
  }
  for (const m of code.matchAll(MDLINK)) {
    const start = m.index + m[0].indexOf("](") + 2
    const end = start + m[2].length
    out.push({ start, end, target: safeDecode(text.slice(start, end)), embed: m[1] === "!", isMarkdown: true })
  }
  return out
}

export const extractLinks = (text: string, line: number): Link[] => findLinks(text).map(({ target, embed, start }) => ({ target, embed, line: line + countNl(text, start) }))

/** Replaces the targets of the links in a note, also in its properties, by the paths without `.md` that `change` returns. */
export function relink(note: string, change: (target: string, isMarkdown: boolean) => string | undefined): string {
  let out = ""
  let at = 0
  for (const b of parseBlocks(note).filter(hasLinks)) {
    const links = findLinks(note.slice(b.start, b.end)).sort((x, y) => x.start - y.start)
    for (const { start, end, target, isMarkdown } of links) {
      const path = change(target, isMarkdown)
      // A link can be in the target of another one.
      if (path === undefined || b.start + start < at) continue
      out += note.slice(at, b.start + start) + (isMarkdown ? `${encodePath(path)}.md` : path)
      at = b.start + end
    }
  }
  return out + note.slice(at)
}

/** Only what would end the target of a Markdown link or be decoded in it. */
const encodePath = (path: string) => path.replace(/[\s%]/g, encodeURIComponent).replace(/\(/g, "%28").replace(/\)/g, "%29")

function safeDecode(s: string): string {
  try {
    return decodeURI(s)
  } catch {
    return s
  }
}

function countNl(s: string, upto: number): number {
  let n = 0
  for (let k = 0; k < upto; k++) if (s.charCodeAt(k) === 10) n++
  return n
}

export const extractTags = (text: string) => maskedTags(maskInline(text))

/** The tags in a text from `maskInline`. */
export function maskedTags(masked: string): string[] {
  const out: string[] = []
  for (const m of masked.matchAll(TAG)) if (!/^\d+$/.test(m[2])) out.push(m[2])
  return out
}

export function parseFrontmatter(raw: string): Record<string, unknown> {
  const lines = splitLines(raw.replace(/[\r\0\uFEFF]/g, "")).slice(1, -1)
  if (lines.some((l) => /^\t\s*[^\s#]/.test(l))) return {}
  const body = lines.map((l) => (/^[\t#]/.test(l) ? "\n" : l)).join("")
  try {
    const v = toJson(parseYaml(body, { schema: "core", merge: false, resolveKnownTags: false, mapAsMap: true, logLevel: "error" }))
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function toJson(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(toJson)
  if (typeof v === "number" && !Number.isFinite(v)) return null
  if (typeof v === "string" && /\p{Surrogate}/u.test(v)) throw new Error("Half a character")
  if (!(v instanceof Map)) return v
  const entries = [...v].map(([key, value]) => [toJson(key), toJson(value)])
  if (entries.some(([key]) => key === null)) throw new Error("A key is missing")
  return Object.fromEntries(entries.filter(([key]) => typeof key !== "object"))
}

export function basename(path: string): string {
  const name = path.split("/").pop() ?? path
  return name.replace(/\.md$/i, "")
}

export function parseNote(path: string, text: string): ParsedNote {
  const blocks = parseBlocks(text)
  const fmBlock = blocks[0]?.kind === "frontmatter" ? blocks[0] : undefined
  const frontmatter = fmBlock ? parseFrontmatter(text.slice(fmBlock.start, fmBlock.end)) : {}
  const links: Link[] = []
  const tags = new Set<string>()
  const fmTags = frontmatter.tags
  for (const t of Array.isArray(fmTags) ? fmTags.flat(Infinity) : typeof fmTags === "string" ? fmTags.split(/[,\s]+/) : []) {
    if (t && typeof t !== "object") tags.add(String(t).replace(/^#/, ""))
  }
  for (const b of blocks.filter(hasLinks)) {
    links.push(...extractLinks(text.slice(b.start, b.end), b.line))
    for (const t of extractTags(b.text)) tags.add(t)
  }
  const h1 = blocks.find((b) => b.kind === "heading" && b.level === 1)
  const title = typeof frontmatter.title === "string" ? frontmatter.title : h1 ? h1.text.trim() : basename(path)
  return { frontmatter, blocks, links, tags: [...tags], title }
}
