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
  /** With the anchor. In a wikilink the name of a file may have a `#` as well, so only the vault knows where it ends. */
  target: string
  embed: boolean
  isMarkdown: boolean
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
const MATH_OPEN = (line: string) => /^\s*\$\$/.test(line) && !/^\s*\$\$.+?\$\$\s*\S/.test(line)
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

function dedent(lines: string[]): string[] {
  const margin = lines.reduce((min, l) => (l.trim() === "" ? min : Math.min(min, indentWidth(l))), Infinity)
  return lines.map((l) => " ".repeat(Math.max(0, indentWidth(l) - margin)) + l.replace(/^[ \t]+/, ""))
}

export const isCodeItem = (b: Block) => b.kind === "item" && FENCE.test(b.text)

/** Whether links and tags in it count. */
export const isProse = (b: Block) => !["code", "frontmatter", "blank", "math"].includes(b.kind) && !isCodeItem(b)

export function parseBlocks(text: string): Block[] {
  const lines = splitLines(text)
  const blocks: Block[] = []
  const offsets: number[] = []
  let off = 0
  for (const l of lines) {
    offsets.push(off)
    off += l.length
  }
  offsets.push(off)

  const push = (kind: BlockKind, from: number, to: number, extra: Partial<Block> = {}) => {
    blocks.push({ kind, start: offsets[from], end: offsets[to], line: from, lineCount: to - from, indent: 0, level: 0, marker: "", text: "", parent: -1, ...extra })
  }

  let i = frontmatterLines(lines)
  if (i > 0) push("frontmatter", 0, i)

  while (i < lines.length) {
    const line = stripEol(lines[i])
    const from = i
    const fence = FENCE.exec(line)
    if (fence) {
      i = fenceEnd(lines, from, fence[1])
      push("code", from, i)
      continue
    }
    if (MATH_OPEN(line)) {
      const single = /^\s*\$\$.*\$\$\s*$/.test(line) && line.trim().length > 4
      i++
      if (!single) {
        while (i < lines.length && !/\$\$\s*$/.test(stripEol(lines[i]))) i++
        i = Math.min(i + 1, lines.length)
      }
      push("math", from, i)
      continue
    }
    if (line.trim() === "") {
      while (i < lines.length && stripEol(lines[i]).trim() === "") i++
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
        push("item", from, i, { indent, marker: item[0], text: [text, ...dedent(lines.slice(from + 1, i).map(stripEol))].join("\n") })
        continue
      }
      i++
      while (i < lines.length) {
        const l = stripEol(lines[i])
        if (l.trim() === "" || ITEM.test(l) || FENCE.test(l) || indentWidth(l) <= indent) break
        i++
      }
      push("item", from, i, { indent, marker: item[0], text: [text, ...lines.slice(from + 1, i).map((l) => l.trim())].join("\n") })
      continue
    }
    if (/^ {0,3}>/.test(line)) {
      while (i < lines.length && /^ {0,3}>/.test(stripEol(lines[i]))) i++
      push("quote", from, i, { text: lines.slice(from, i).map((l) => stripEol(l).replace(/^ {0,3}> ?/, "")).join("\n") })
      continue
    }
    if (/^\s*\|/.test(line)) {
      while (i < lines.length && /^\s*\|/.test(stripEol(lines[i]))) i++
      push("table", from, i, { text: lines.slice(from, i).map(stripEol).join("\n") })
      continue
    }
    i++
    while (i < lines.length) {
      const l = stripEol(lines[i])
      if (l.trim() === "" || FENCE.test(l) || HEADING.test(l) || ITEM.test(l) || /^ {0,3}>/.test(l) || MATH_OPEN(l)) break
      i++
    }
    push("paragraph", from, i, { text: lines.slice(from, i).map(stripEol).join("\n") })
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

export function maskInline(text: string): string {
  let s = text
  s = maskWith(s, /<!--[\s\S]*?-->|%%[\s\S]*?%%/g)
  s = maskWith(s, /(`+)[\s\S]*?\1/g)
  s = maskWith(s, /\$\$[\s\S]*?\$\$|\$(?=\S)(?:\\\$|[^$\n])*?\S\$|\$[^\s$]\$/g)
  s = maskWith(s, /!?\[\[[^\]\n]*\]\]/g)
  s = maskWith(s, /\]\([^)\s]*\)/g)
  s = maskWith(s, /<https?:[^>\s]*>|https?:\/\/[^\s)>\]]+/g)
  s = maskWith(s, /<\/?[a-zA-Z][^<>\n]*>/g)
  return s
}

const UNLINKABLE = new RegExp(`\\[[^\\]${MASK}]*${MASK}|#[\\p{L}\\p{N}_/-]+|[ \\t]\\^[A-Za-z0-9-]+\\s*$`, "gu")

/** Also masks the labels of links, tags and the block id in a line from `maskInline`, which a link in them would break. */
export const maskUnlinkable = (masked: string) => maskWith(masked, UNLINKABLE)

const WIKILINK = /(!?)\[\[([^\]|\n]*)(?:\|[^\]\n]*)?\]\]/g
const MDLINK = /(!?)\[[^\]\n]*\]\(([^)\s#]+\.md(?:#[^)\s]*)?)\)/g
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
    if (target && !target.startsWith("#")) out.push({ start, end, target, embed: m[1] === "!", isMarkdown: false })
  }
  for (const m of code.matchAll(MDLINK)) {
    const start = m.index + m[0].indexOf("](") + 2
    const end = start + m[2].length
    out.push({ start, end, target: decodeTarget(text.slice(start, end)), embed: m[1] === "!", isMarkdown: true })
  }
  return out
}

export const extractLinks = (text: string, line: number): Link[] =>
  findLinks(text).map(({ target, embed, isMarkdown, start }) => ({ target, embed, isMarkdown, line: line + countNl(text, start) }))

/** Replaces the names in the links of a note, also in its properties, by those that `change` returns with the anchor that stays. If the properties would then be read as others, their links stay. */
export function relink(note: string, change: (target: string, isMarkdown: boolean) => { name: string; anchor: string } | undefined): string {
  let out = ""
  let at = 0
  for (const b of parseBlocks(note)) {
    const isYaml = b.kind === "frontmatter"
    if (!isProse(b) && !isYaml) continue
    const text = note.slice(b.start, b.end)
    const changes: { start: number; end: number; name: string; quote: string }[] = []
    for (const { start, end, target, isMarkdown } of findLinks(text).sort((x, y) => x.start - y.start)) {
      const quote = isYaml ? quoteAt(text, start) : ""
      const changed = change(unquoted(target, quote), isMarkdown)
      // A link can be in the target of another one.
      if (!changed || start < (changes.at(-1)?.end ?? 0)) continue
      const anchors = changed.anchor.split("#").length - 1
      const old = text.slice(start, end).split("#").slice(0, -anchors || undefined).join("#")
      changes.push({ start, end: start + old.length, name: isMarkdown ? encodePath(changed.name) : changed.name, quote })
    }
    const written = (names: string[]) => names.reduce((s, name, i) => s + name + text.slice(changes[i].end, changes[i + 1]?.start), text.slice(0, changes[0]?.start))
    const changed = written(changes.map(({ name, quote }) => quoted(name, quote)))
    if (isYaml && changes.length) {
      const expected = values(written(changes.map((_, i) => `\uE000${i}\uE001`))).replace(/\uE000(\d+)\uE001/g, (_, i) => JSON.stringify(changes[i].name).slice(1, -1))
      if (values(changed) !== expected) continue
    }
    out += note.slice(at, b.start) + changed
    at = b.end
  }
  return out + note.slice(at)
}

/** The properties as JSON. For YAML `[[Cell]]` is a list in a list, which no text can be read from, so what is in one does not count. */
const values = (yaml: string) => JSON.stringify(parseFrontmatter(yaml), (_, v) => (Array.isArray(v) ? v.map((x) => (Array.isArray(x) ? null : x)) : v))

/** The quotation mark of the YAML string around this place, if it began on the same line. */
function quoteAt(yaml: string, place: number): string {
  let quote = ""
  let canBegin = true
  for (let i = yaml.lastIndexOf("\n", place - 1) + 1; i < place; i++) {
    const c = yaml[i]
    if (!quote && canBegin && /['"]/.test(c)) quote = c
    else if (!quote) canBegin = /[:,[{-]/.test(c) || (canBegin && /[ \t]/.test(c))
    else if ((c === "\\" && quote === '"') || (c === "'" && quote === "'" && yaml[i + 1] === "'")) i++
    else if (c === quote) quote = ""
  }
  return quote
}

const quoted = (s: string, quote: string) => (quote === "'" ? s.replaceAll("'", "''") : quote ? s.replace(/["\\]/g, "\\$&") : s)
const unquoted = (s: string, quote: string) => (quote === "'" ? s.replaceAll("''", "'") : quote ? s.replace(/\\(["\\])/g, "$1") : s)

/** Only what would end the target of a Markdown link or be decoded in it. */
const encodePath = (path: string) => path.replace(/[\s%]/g, encodeURIComponent).replace(/\(/g, "%28").replace(/\)/g, "%29")

/** An anchor with a broken escape does not keep the name from being decoded. */
export const decodeTarget = (target: string) => target.split("#").map(safeDecode).join("#")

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
  for (const b of blocks) {
    if (!isProse(b)) continue
    links.push(...extractLinks(text.slice(b.start, b.end), b.line))
    for (const t of extractTags(b.text)) tags.add(t)
  }
  const h1 = blocks.find((b) => b.kind === "heading" && b.level === 1)
  const title = typeof frontmatter.title === "string" ? frontmatter.title : h1 ? h1.text.trim() : basename(path)
  return { frontmatter, blocks, links, tags: [...tags], title }
}
