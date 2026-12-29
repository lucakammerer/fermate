import { parse as parseYaml, parseDocument, visit } from "yaml"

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
const isOneLineMath = (line: string) => /^\s*\$\$.*\$\$\s*$/.test(line) && line.trim().length > 4
const MATH_OPEN = (line: string) => /^\s*\$\$/.test(line) && !/^\s*\$\$.+?\$\$\s*\S/.test(line)
/** Also with an id after it, so that writing one changes no formula. */
const MATH_END = /\$\$(\s*[ \t]\^[A-Za-z0-9-]+)?\s*$/
/** What no formula has: cards and ids. Double braces after a command, `^`, `_` or another brace are LaTeX, and short ids exponents. */
const DELIMITER = />>|<<|<>|::|;;/
const CLOZE_START = /\{\{(?<![\\^_}][A-Za-z]*\{\{)/
const LONG_ID = /[ \t]\^[A-Za-z0-9-]{4,}[ \t]*$/
/** Starts at the first of several blanks, as trying it at each of them takes seconds for a long row. */
const BLOCK_ID = /(?<![ \t])[ \t]+\^([A-Za-z0-9-]+)[ \t]*$/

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

/** The line after the code of a fence, which ends at the latest with the list item it is in. `below` is the next fence like it, whose end is known. */
function fenceEnd(lines: string[], from: number, fence: string, marker = "", below?: { line: number; end: number }): number {
  const close = new RegExp(`^[ \\t]*${fence[0]}{${fence.length},}[ \\t]*$`)
  const indent = marker ? indentWidth(marker) : -1
  const column = indentWidth(marker.replace(/[^\t]/g, " "))
  for (let i = from + 1; i < lines.length; i++) {
    if (below && i > below.line) return below.end
    const l = stripEol(lines[i])
    if (l.trim() !== "" && indentWidth(l) <= indent) return i
    if (indentWidth(l) < column + 4 && close.test(l)) return i + 1
  }
  return lines.length
}

const hasLongId = (text: string) => LONG_ID.test(text) && LONG_ID.test(maskInline(text))
const looksLikeCard = (text: string) => DELIMITER.test(text) || text.includes("}}", (CLOZE_START.exec(text)?.index ?? Infinity) + 2)
const hasCard = (text: string) => looksLikeCard(text) && looksLikeCard(maskInline(text))
const isTextOnly = (text: string) => hasLongId(text) || hasCard(text)

/** Whether it has only the `$$` that closes a formula and maybe an id. */
const isClosingLine = (l: string) => l.trim().search(MATH_END) === 0

/** Whether a formula starts here, unlike `$$ is the shell`, which is text. */
const startsFormula = (l: string) => /^\s*\$\$(?!\s+\S)/.test(l)

/** Whether it starts with `$$` and has no other one, as `$$x$$` has. */
const hasOnlyFirst = (l: string) => /^\s*\$\$(?![^]*\$\$)/.test(l)

/** Whether it has a single `$$`, unlike `Q >> $$x$$`. */
const hasOne = (l: string) => !/\$\$[^]*\$\$/.test(l)

const isNewBlock = (l: string) => l.trim() === "" || HEADING.test(l) || FENCE.test(l) || ITEM.test(l)
/** Whether a paragraph goes on with this line. */
const goesOn = (l: string) => !isNewBlock(l) && !/^ {0,3}>/.test(l) && !MATH_OPEN(l)

/** The indent of the list item that text outside of all of them is in. */
const NO_ITEM = Infinity

interface Close {
  line: number
  /** The indent of what follows an empty line in the formula, which then has to be in a list item. */
  indent?: number
  /** Whether a card or an id is in between, so that it is none. */
  hidesText: boolean
}

/** The line that closes the formula that `text`, the end of the line `from`, leaves open. */
function formulaClose(lines: string[], from: number, text: string): Close | undefined {
  if (!text.includes("$$")) return undefined
  const line = lines[from]
  const open = maskInline(text).indexOf("$$")
  if (open < 0 || HEADING.test(line) || /^( {0,3}>|\s*\|)/.test(line)) return undefined
  const margin = indentWidth(line) + (ITEM.test(line) ? 1 : 0)
  let indent: number | undefined
  let hidesText = isTextOnly(text.slice(open + 2))
  for (let i = from + 1; i < lines.length; i++) {
    const l = lines[i]
    if (l.trim() === "") {
      indent ??= NO_ITEM
      continue
    }
    if (indent !== undefined) indent = Math.min(indent, indentWidth(l))
    const isItem = ITEM.test(l)
    const close = l.indexOf("$$")
    if (HEADING.test(l) || FENCE.test(l.replace(ITEM, "")) || (isItem && indentWidth(l) < margin)) return undefined
    hidesText ||= isTextOnly(close < 0 ? l : l.slice(0, close))
    if (close < 0) continue
    if (indent !== undefined) return hasOnlyFirst(l) ? { line: i, indent, hidesText } : undefined
    // `- y $$` ends a formula, but `- Hotel $$` with more in it is an item.
    const hasMore = !MATH_END.test(l) || indentWidth(lines[i + 1] ?? "") > indentWidth(l)
    return isItem && hasMore ? undefined : { line: i, hidesText }
  }
  return undefined
}

interface Formula {
  /** The line that closes it. */
  end: number
  /** What the ids and cards that are hidden from its line to the end of the note and the formulas that stay open cost. */
  cost: number
  /** Whether it is a block of its own, without text after it. */
  isBlock?: boolean
  /** Whether it is none but a paragraph, as `$$ is the shell` that nothing closes. */
  isText?: boolean
  /** Whether the first of these formulas has an empty line. */
  isApart?: boolean
}

const isInItem = (l: string, indent: number) => indentWidth(l) > indent && l.trim() !== "" && !ITEM.test(l) && !FENCE.test(l)

/**
 * For each line with `$$` the last formula that starts in its text, by the indent of the list item it is
 * in, and the one that is a block of its own if a block starts with this line. A line with `$$` can close
 * a formula or open one. Going up from the end of the note, the reading that costs least is chosen.
 */
function findFormulas(lines: string[]): { inText: Map<number, Formula>[]; own: Formula[] } {
  const inText: Map<number, Formula>[] = Array(lines.length)
  const own: Formula[] = Array(lines.length)
  if (!lines.some((l) => l.includes("$$"))) return { inText, own }
  const markers = lines.map((l) => ITEM.exec(l)?.[0])
  let indents = [NO_ITEM]
  const itemsOf = lines.map((l, i) => {
    // Below an empty line only a formula can go on with an item, if it is indented more.
    if (i > 0 && l.trim() !== "" && lines[i - 1].trim() === "") indents = indents.filter((item) => item === NO_ITEM || item < indentWidth(l))
    if (markers[i] !== undefined && !indents.includes(indentWidth(l))) indents = [...indents, indentWidth(l)]
    return indents
  })
  // More than all formulas together that have what looks like a card, as `x ::= y` does.
  const cardCost = lines.length
  // More than all cards and open formulas together. Text that is replaced can lose cards, but keeps its id.
  const idCost = 2 * lines.length * cardCost
  const cost: number[] = Array(lines.length + 1).fill(0)
  const textFrom = [...cost]
  const textCost = (l: string) => (hasLongId(l) ? idCost : isTextOnly(l) ? cardCost : 0)
  // What follows the first `$$` of a line.
  const rests: Map<number, Formula>[] = Array(lines.length)
  // Whether the first formula from this line on has an empty line.
  const apart: boolean[] = Array(lines.length + 1).fill(false)
  const readIn = (indent: number, from: number): Pick<Formula, "cost" | "isApart"> => {
    let i = from
    while (i < lines.length && isInItem(lines[i], indent)) {
      const text = inText[i]?.get(indent)
      if (text) return text
      i++
    }
    return { cost: cost[i], isApart: apart[i] }
  }
  // The next lines with `$$`, with `$$` at the end, without text and with a code fence.
  let next = lines.length
  let close = lines.length
  let empty = lines.length
  let code = lines.length
  // Whether this `$$` at the end is in a text that has an id or goes on, but not with a card.
  let closesText = false
  const fences = new Map<string, { line: number; end: number }>()
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    const at = line.indexOf("$$")
    // The id after a formula does not count, so that writing one changes no reading.
    textFrom[i] = textFrom[i + 1] + textCost(at < 0 ? line : line.replace(MATH_END, () => "$$"))
    const marker = markers[i]
    const indent = marker === undefined ? NO_ITEM : indentWidth(line)
    const closed = at < 0 ? undefined : formulaClose(lines, i, line)
    if (at >= 0) {
      const read = (text: string, closed: Close | undefined) => {
        const below = closed?.indent
        // Over an empty line `It costs $$` is as likely to be text above a formula.
        const start = text.replace(ITEM, "")
        const isSure = below === undefined || (startsFormula(start) && hasOnlyFirst(start))
        return new Map(
          itemsOf[i].map((item) => {
            const next = readIn(item, i + 1)
            // Otherwise this `$$` would stay open for a formula with an empty line that starts with its end.
            const isTorn = item !== NO_ITEM && closed && below === undefined && next.isApart
            const single = { end: i, cost: next.cost + (isTorn ? cardCost : 0) }
            const rest = closed && !closed.hidesText && (below === undefined || item < below) ? rests[closed.line].get(item) : undefined
            const isBetter = rest && (rest.cost < single.cost || (isSure && rest.cost === single.cost))
            return [item, isBetter ? { ...rest, isApart: below !== undefined } : single]
          }),
        )
      }
      const rest = line.slice(at + 2)
      inText[i] = read(line, closed)
      rests[i] = read(rest, formulaClose(lines, i, rest))
    }
    if (at >= 0 && MATH_OPEN(line) && isOneLineMath(line)) own[i] = { end: i, cost: cost[i + 1], isBlock: true }
    else if (at >= 0 && MATH_OPEN(line)) {
      // But no formula opens with an id.
      const textHere = textFrom[i + 1] + textCost(line)
      // One that is never closed ends with its paragraph, at the latest in front of a card. An id of a text stays visible.
      const isText = !startsFormula(line) && !MATH_END.test(line)
      const isIn = (l: string) => (isText ? goesOn(l) && !hasCard(l) : !isNewBlock(l) && !isTextOnly(l))
      let stop = i + 1
      while (stop < next && isIn(lines[stop])) stop++
      const hidden = isText ? (hasCard(line) ? cardCost : 0) : textHere - textFrom[stop]
      const ways: Formula[] = [{ end: stop - 1, cost: hidden + cost[stop] + cardCost, isBlock: !isText, isText }]
      // One with both a card and an empty line in it is two single `$$`, as is one that ends in a text
      // with an id or more lines, and none goes over code or another `$$`.
      const isFormulaEnd = !closesText || isClosingLine(lines[close])
      if (close < code && close === next && hasOne(lines[close]) && (empty > close || (isFormulaEnd && textHere === textFrom[close + 1]))) {
        const hidden = textHere - textFrom[close + 1]
        // `- Q >> It is $$` starts one, but `v ::= z $$` ends a grammar.
        const isFormula = startsFormula(line) && hidden < idCost && !(ITEM.test(lines[close]) && hasCard(lines[close]))
        ways.unshift({ end: close, cost: (isFormula ? Math.min(hidden, 1) : hidden) + cost[close + 1], isBlock: true })
      }
      // With text after it, which can be a card. Over an empty line only `$$` at the start of a line closes it,
      // and right below one that line is a text of its own.
      const isClosed = lines[next - 1].trim() !== "" && ((closed && !closed.hidesText) || (next < code && textHere === textFrom[next] && /^\s*\$\$/.test(lines[next])))
      const rest = isClosed && rests[next].get(NO_ITEM)
      if (rest && (next < close || rest.end > next)) ways.unshift({ end: rest.end, cost: rest.cost })
      const way = ways.reduce((a, b) => (b.cost < a.cost ? b : a))
      own[i] = { ...way, isApart: empty < next && next <= way.end }
    }
    const fence = /```|~~~/.test(line) && FENCE.exec(line.slice(marker?.length))
    // The id of code in a list item is on the line of the fence and stays visible.
    if (fence) {
      const key = `${marker}${fence[1]}`
      const end = fenceEnd(lines, i, fence[1], marker, fences.get(key))
      fences.set(key, { line: i, end })
      cost[i] = textFrom[i + 1] - textFrom[end] + cost[end]
    } else {
      const read = own[i] ?? inText[i]?.get(indent) ?? readIn(indent, i + 1)
      cost[i] = read.cost
      apart[i] = read.isApart ?? false
    }
    if (at >= 0 && MATH_END.test(line)) {
      close = i
      const below = lines[i + 1] ?? ""
      const hasFormula = (inText[i].get(indent)?.end ?? i) > i
      closesText = BLOCK_ID.test(line)
      if (!HEADING.test(line) && (goesOn(below) || (hasFormula && !MATH_OPEN(below)))) {
        let j = i + 1
        while (j < next && goesOn(lines[j]) && !hasCard(lines[j])) j++
        closesText = !goesOn(lines[j] ?? "") || !hasCard(lines[j])
      }
    }
    if (at >= 0) next = i
    if (line.trim() === "") empty = i
    if (fence) code = i
  }
  return { inText, own }
}

function dedent(lines: string[]): string[] {
  const margin = lines.reduce((min, l) => (l.trim() === "" ? min : Math.min(min, indentWidth(l))), Infinity)
  return lines.map((l) => " ".repeat(Math.max(0, indentWidth(l) - margin)) + l.replace(/^[ \t]+/, ""))
}

/** The characters of Chinese and Japanese, which have no spaces between words, for a class in a regular expression. */
export const UNSPACED = "\\u3005-\\u3007\\u3031-\\u3035\\u3041-\\u30ff\\u31f0-\\u31ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uff66-\\uff9f\\u{20000}-\\u{3ffff}"

export const isCodeItem = (b: Block) => b.kind === "item" && FENCE.test(b.text)

/** Whether links and tags in it count. */
export const isProse = (b: Block) => !["code", "frontmatter", "blank", "math"].includes(b.kind) && !isCodeItem(b)

/** The block in the note without its id, which other programs can also write in a line of its own. */
export function withoutId(source: string, b: Block): string {
  const block = source.slice(b.start, b.end)
  const text = isCodeItem(b) ? splitLines(block)[0] : isProse(b) ? block : ""
  return text.replace(/(?<![ \t])[ \t]*(?<!\S)\^[A-Za-z0-9-]+[ \t]*(?=(\r?\n)?$)/, "") + block.slice(text.length)
}

const hasLinks = (b: Block) => isProse(b) || b.kind === "frontmatter"

export function parseBlocks(text: string): Block[] {
  // Some programs on Windows start every file with a byte order mark.
  const mark = text.startsWith("\uFEFF") ? 1 : 0
  const raw = splitLines(text.slice(mark))
  const lines = raw.map(stripEol)
  const blocks: Block[] = []
  const offsets: number[] = []
  let off = mark
  for (const l of raw) {
    offsets.push(off)
    off += l.length
  }
  offsets.push(off)
  const { inText, own } = findFormulas(lines)
  const textEnd = (i: number, indent: number) => inText[i]?.get(indent)?.end ?? i

  const push = (kind: BlockKind, from: number, to: number, extra: Partial<Block> = {}) => {
    blocks.push({ kind, start: offsets[from], end: offsets[to], line: from, lineCount: to - from, indent: 0, level: 0, marker: "", text: "", parent: -1, ...extra })
  }

  let i = frontmatterLines(lines)
  if (i > 0) push("frontmatter", 0, i, { start: 0 })
  else if (mark) push("blank", 0, 0, { start: 0 })

  while (i < lines.length) {
    const line = lines[i]
    const from = i
    const fence = FENCE.exec(line)
    if (fence) {
      i = fenceEnd(lines, from, fence[1])
      push("code", from, i)
      continue
    }
    if (own[i]?.isBlock) {
      i = own[i].end + 1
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
      do i = textEnd(i, indent) + 1
      while (i < lines.length && isInItem(lines[i], indent))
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
      const end = own[i]?.end ?? textEnd(i, NO_ITEM)
      // The next line is a new block, as after a formula that is a block of its own or in front of a card.
      const isClosed = own[i]?.isText || (end > i && isClosingLine(lines[end]))
      i = end + 1
      if (isClosed || !goesOn(lines[i] ?? "")) break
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
/** An opener that nothing closes would search the rest of the text again and again. So these expressions then match all that it searched, with an empty group `open`. No other opener in there is closed, only `within` can match in it. */
const maskWith = (s: string, re: RegExp, within?: RegExp): string =>
  s.replace(re, (m: string, ...rest: unknown[]) => {
    if ((rest.at(-1) as { open?: string }).open !== "") return MASK.repeat(m.length)
    return within ? maskWith(m, within) : m
  })

const MATH = /\$\$[\s\S]*?\$\$|\$(?=\S)(?:\\\$|[^$\n])*?\S\$|\$[^\s$]\$/g
/** What follows the label of a Markdown link: the target, in `<>` or with brackets in pairs, and maybe a title. */
const TARGET = /\]\((?:[ \t]*(<[^<>\n]*>|(?![ \t<])(?:[^()\s]*(?:\([^()\s]*\)[^()\s]*)*|[^)\s]*))(?:[ \t]+(?:"[^\n]{0,1000}?"|'[^\n]{0,1000}?'|\([^\n]{0,1000}?\)))?[ \t]*\)|(?<open>)(?:(?!<)[^)\s\]]*(?:\](?!\([ \t<])[^)\s\]]*)*)?)/
const TARGETS = new RegExp(TARGET, "g")
const COMMENT = /<!--[\s\S]*?(?:-->|(?<open>$))/g
const COMMENTS = /<!--[\s\S]*?(?:-->|(?<open>$))|%%[\s\S]*?%%/g
const URLS = /<https?:[^>\s]*(?:>|(?<open>))|https?:\/\/[^\s)>\]]+/g
const CLOZE = /\{\{[\s\S]*?(?:\}\}|(?<open>$))/g

/** Code closes at as many backticks as it opens with, or at fewer if there are none. */
function maskTicks(text: string): string {
  const runs = [...text.matchAll(/`+/g)].map((m) => ({ start: m.index, end: m.index + m[0].length, longestBelow: 0 }))
  for (let i = runs.length - 2; i >= 0; i--) runs[i].longestBelow = Math.max(runs[i + 1].longestBelow, runs[i + 1].end - runs[i + 1].start)
  let out = ""
  let at = 0
  for (let i = 0; i < runs.length; ) {
    const start = Math.max(at, runs[i].start)
    const length = runs[i].end - start
    const ticks = Math.max(Math.min(length, runs[i].longestBelow), length >> 1)
    if (!ticks) {
      i++
      continue
    }
    let close = start + ticks
    if (close + ticks > runs[i].end) {
      do i++
      while (runs[i].end - runs[i].start < ticks)
      close = runs[i].start
    }
    out += text.slice(at, start) + MASK.repeat(close + ticks - start)
    at = close + ticks
  }
  return out + text.slice(at)
}

const maskCode = (text: string) => maskTicks(maskWith(text, COMMENTS, /%%[\s\S]*?%%/g))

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
  s = maskWith(s, /!?\[\[[^\]\n]*(?:\]\]|(?<open>))/g)
  s = maskWith(s, TARGETS)
  s = maskWith(s, URLS, /https?:\/\/[^\s)>\]]+/g)
  s = maskWith(s, /<\/?[a-zA-Z][^<>\n]*>/g)
  return s
}

/** The clozes in a text from `maskInline`. */
export const clozeSpans = (masked: string) => [...masked.matchAll(CLOZE)].filter((m) => m.groups!.open === undefined)

export const maskClozes = (masked: string) => maskWith(masked, CLOZE)

/** The definition of where a reference leads. */
const DEFINITION = /\[(?!\^)[^\][\n]*\]:[^\n]*/g
/** What an open `[[` could take in, a word that a link must not begin with, a tag or a block id. */
const UNLINKABLE = /\[\[[^\n]*|[[!\\][\p{L}\p{N}]+|#[\p{L}\p{N}\p{M}_/-]+|[ \t]\^[A-Za-z0-9-]+[^\S\n]*(?=\n|$)/gu

/** Like `maskInline`, but also masks what another link would break: labels, footnotes and callout types, addresses, tags and block ids. */
export function maskUnlinkable(text: string): string {
  // `maskInline` takes the bracket before a target for a part of it.
  const inline = maskInline(text).replaceAll(MASK, (m, at: number) => (text.startsWith("](", at) ? "]" : m))
  const s = maskWith(inline, DEFINITION)
  const open: number[] = []
  const outer: { start: number; end: number }[] = []
  for (const { 0: bracket, index } of s.matchAll(/\\[^]|[[\]]/g)) {
    if (bracket === "[") open.push(index)
    const start = bracket === "]" ? open.pop() : undefined
    if (start === undefined) continue
    while (outer.length && outer.at(-1)!.start > start) outer.pop()
    outer.push({ start, end: index + 1 })
  }
  let masked = ""
  for (const { start, end } of outer) masked += s.slice(masked.length, start) + MASK.repeat(end - start)
  masked += s.slice(masked.length)
  const words = masked.replace(/\S+/g, (word) => (/@|www\./.test(word) ? MASK.repeat(word.length) : word))
  return maskWith(words, UNLINKABLE)
}

const WIKILINK = /(!?)\[\[([^\]\n]*)(\]\])?/g
/** Without an extension it can also be `P[X](t)` in a formula. */
const isFile = (target: string) => /[^/]\.\w+$/.test(target) && !target.includes("://")
const TAG = /(^|[\s(])#([\p{L}\p{N}_][\p{L}\p{N}\p{M}_/-]*)/gu

interface FoundLink {
  /** Where its target is in the text. */
  start: number
  end: number
  /** Where each `#` of the target is. */
  hashes: number[]
  target: string
  embed: boolean
  isMarkdown: boolean
  /** Of the text in the properties that it is in. */
  quote?: string
}

const maskSpans = (text: string) => maskWith(maskTicks(text), COMMENT)

/** The links in `text` where `code`, the same with a mask over some of it, has them. */
function findLinks(text: string, code = maskSpans(text)): FoundLink[] {
  const out: FoundLink[] = []
  const add = (start: number, written: string, embed: boolean, isMarkdown: boolean) => {
    const end = start + written.length
    const source = text.slice(start, end)
    const target = isMarkdown ? decodeTarget(source) : source.trim()
    if (!target || target.startsWith("#")) return
    out.push({ start, end, hashes: [...source.matchAll(/#/g)].map((m) => start + m.index), target, embed, isMarkdown })
  }
  // In a table, a backslash keeps the `|` from starting a new cell.
  for (const m of code.matchAll(WIKILINK)) if (m[3]) add(m.index + m[1].length + 2, m[2].replace(/\\?\|[^]*/, ""), m[1] === "!", false)
  const label = /(!?)\[[^\]\n]*(\]\()?/g
  const target = new RegExp(TARGET, "y")
  // No target that starts before it is closed.
  let open = 0
  for (let m = label.exec(code); m; m = label.exec(code)) {
    const at = label.lastIndex - 2
    if (!m[2] || at < open) continue
    target.lastIndex = at
    const [, found] = target.exec(code)!
    if (found === undefined) {
      open = target.lastIndex
      continue
    }
    label.lastIndex = target.lastIndex
    const isQuoted = found.startsWith("<")
    const written = isQuoted ? found.slice(1, -1) : found
    if (isFile(written.split("#")[0])) add(code.indexOf(found, at + 2) + Number(isQuoted), written, m[1] === "!", true)
  }
  return out
}

/** The links in the properties as YAML reads them, which knows no code. */
function propertyLinks(raw: string): FoundLink[] {
  if (!/\[\[|\]\(/.test(raw)) return []
  const out: FoundLink[] = []
  let unquoted = ""
  let at = 0
  for (const [start, end] of quotedTexts(raw)) {
    const { text, places } = unquote(raw.slice(start, end))
    const place = (at: number) => start + places[at]
    for (const l of findLinks(text, text)) out.push({ ...l, start: place(l.start), end: place(l.end), hashes: l.hashes.map(place), quote: raw[start] })
    unquoted += raw.slice(at, start) + MASK.repeat(end - start)
    at = end
  }
  return [...findLinks(raw, unquoted + raw.slice(at)), ...out]
}

const linksOf = (b: Block, text: string) => (b.kind === "frontmatter" ? propertyLinks(text) : findLinks(text))

function withLine(links: FoundLink[], text: string, line: number): Link[] {
  let at = 0
  return links.map(({ target, embed, isMarkdown, start }) => {
    for (; at < start; at++) if (text[at] === "\n") line++
    for (; at > start; at--) if (text[at - 1] === "\n") line--
    return { target, embed, isMarkdown, line }
  })
}

export const extractLinks = (text: string, line: number): Link[] => withLine(findLinks(text), text, line)

/** Replaces the names in the links of a note, also in its properties, by those that `change` returns with the anchor that stays. If the properties would then be read as others, their links stay. */
export function relink(note: string, change: (target: string, isMarkdown: boolean) => { name: string; anchor: string } | undefined): string {
  let out = ""
  let at = 0
  for (const b of parseBlocks(note).filter(hasLinks)) {
    const text = note.slice(b.start, b.end)
    const changes: { start: number; end: number; name: string; quote?: string }[] = []
    for (const { start, end, hashes, target, isMarkdown, quote } of linksOf(b, text).sort((x, y) => x.start - y.start)) {
      const changed = change(target, isMarkdown)
      // A link can be in the target of another one.
      if (!changed || start < (changes.at(-1)?.end ?? 0)) continue
      const anchors = changed.anchor.split("#").length - 1
      changes.push({ start, end: anchors ? hashes.at(-anchors)! : end, name: isMarkdown ? encodePath(changed.name) : changed.name, quote })
    }
    const written = (names: string[]) => names.reduce((s, name, i) => s + name + text.slice(changes[i].end, changes[i + 1]?.start), text.slice(0, changes[0]?.start))
    const changed = written(changes.map(({ name, quote }) => quoted(name, quote)))
    if (b.kind === "frontmatter" && changes.length) {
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

const quoted = (s: string, quote?: string) => (quote === "'" ? s.replaceAll("'", "''") : quote ? s.replace(/["\\]/g, "\\$&") : s)

/** Only what would end the target of a Markdown link or be decoded in it. */
const encodePath = (path: string) => path.replace(/[\s%<>]/g, encodeURIComponent).replace(/\(/g, "%28").replace(/\)/g, "%29")

/** An anchor with a broken escape does not keep the name from being decoded. */
export const decodeTarget = (target: string) => target.split("#").map(safeDecode).join("#")

function safeDecode(s: string): string {
  try {
    return decodeURI(s)
  } catch {
    return s
  }
}

export const extractTags = (text: string) => (text.includes("#") ? maskedTags(maskInline(text)) : [])

/** The tags in a text from `maskInline`. */
export function maskedTags(masked: string): string[] {
  const out: string[] = []
  for (const m of masked.matchAll(TAG)) if (!/^\d+$/.test(m[2])) out.push(m[2].normalize("NFC"))
  return out
}

/** The YAML between the `---` lines without what the parsers stumble over, or with `fill` in place of each such character. */
function yamlOf(raw: string, fill = ""): string {
  const lines = splitLines(raw.replace(/[\r\0\uFEFF]/g, fill)).slice(1, -1)
  return lines.map((l) => (/^(\t\s*)?(#|$)/.test(l) ? `${fill.repeat(l.length - 1)}\n` : l)).join("")
}

/** Where the texts in quotes are, none if YAML cannot read the properties. */
function quotedTexts(raw: string): [start: number, end: number][] {
  const out: [number, number][] = []
  if (!Object.keys(parseFrontmatter(raw)).length) return out
  const offset = raw.indexOf("\n") + 1
  visit(parseDocument(yamlOf(raw, " "), { logLevel: "error" }), {
    Scalar(_, { type, range }) {
      if (range && (type === "QUOTE_SINGLE" || type === "QUOTE_DOUBLE")) out.push([offset + range[0], offset + range[1]])
    },
  })
  return out
}

/** What a text in quotes stands for, and where each character of it comes from. */
function unquote(quoted: string): { text: string; places: number[] } {
  const quote = quoted[0]
  const token = quote === "'" ? /[ \t\r]*\n[ \t\r\n]*|''|[^]/g : /[ \t\r]*\n[ \t\r\n]*|\\(?:x..|u.{4}|U.{8}|\r?\n[ \t\r\n]*|[^])|[^]/g
  let text = ""
  const places: number[] = []
  for (const m of quoted.slice(1, -1).matchAll(token)) {
    const part = m[0].length > 1 ? String(parseYaml(quote + m[0] + quote)) : m[0]
    text += part
    places.push(...Array<number>(part.length).fill(m.index + 1))
  }
  return { text, places: [...places, quoted.length - 1] }
}

export function parseFrontmatter(raw: string): Record<string, unknown> {
  const yaml = yamlOf(raw)
  if (/(^|\n)\t/.test(yaml)) return {}
  try {
    const v = toJson(parseYaml(yaml, { schema: "core", merge: false, resolveKnownTags: false, mapAsMap: true, logLevel: "error" }))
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

const withoutPunctuation = (heading: string) => heading.replace(/[\s!"#$%&()*+,./:;<=>?@[\\\]^`{|}~]+/g, " ").trim().toLowerCase()

/** The index of the heading that a link means. Obsidian leaves out punctuation and can name the headings above it first, as in `Cell#Parts#Wall`. */
export function headingAt(blocks: Block[], anchor: string): number {
  const exact = blocks.findIndex((b) => b.kind === "heading" && b.text.trim().toLowerCase() === anchor.trim().toLowerCase())
  if (exact >= 0) return exact
  const nested = (names: string[]) => {
    let at = -1
    for (const name of names.map(withoutPunctuation).filter(Boolean)) {
      at = blocks.findIndex((b, i) => i > at && b.kind === "heading" && withoutPunctuation(b.text) === name)
      if (at < 0) break
    }
    return at
  }
  const whole = nested([anchor])
  return whole >= 0 ? whole : nested(anchor.split("#"))
}

/** For text that stands with every line or card below it, which would otherwise take a hundred times the size of the note. What would lose its end, like a formula, code or bold text, is left out. */
export function shortened(text: string, length = 200): string {
  if (text.length <= length) return text
  const masked = maskInline(text)
  let end = length
  while (masked[end] === MASK && masked[end - 1] === MASK) end--
  const isText = (at: number) => /\S/.test(masked[at] ?? "")
  const open = new Map<string, number>()
  for (const { 0: sign, index } of masked.matchAll(/\*+|_+|~~+|==+/g)) {
    const after = index + sign.length
    const start = open.get(sign)
    if (start !== undefined && isText(index - 1)) {
      open.delete(sign)
      // Of a text that is bold as a whole, something has to be left.
      if (start > 0 && start < length && after > length) end = Math.min(end, start)
    } else if (isText(after) && !(sign[0] === "_" && isText(index - 1))) open.set(sign, index)
  }
  return `${text.slice(0, end).replace(/[\uD800-\uDBFF]$/, "")}…`
}

export function parseNote(path: string, text: string): ParsedNote {
  const blocks = parseBlocks(text)
  const fmBlock = blocks[0]?.kind === "frontmatter" ? blocks[0] : undefined
  const frontmatter = fmBlock ? parseFrontmatter(text.slice(fmBlock.start, fmBlock.end)) : {}
  const links: Link[] = []
  const tags = new Set<string>()
  const fmTags = frontmatter.tags
  for (const t of Array.isArray(fmTags) ? fmTags.flat(Infinity) : typeof fmTags === "string" ? fmTags.split(/[,\s]+/) : []) {
    if (t && typeof t !== "object") tags.add(String(t).replace(/^#/, "").normalize("NFC"))
  }
  for (const b of blocks.filter(hasLinks)) {
    const source = text.slice(b.start, b.end)
    for (const link of withLine(linksOf(b, source), source, b.line)) links.push(link)
    for (const t of extractTags(b.text)) tags.add(t)
  }
  const h1 = blocks.find((b) => b.kind === "heading" && b.level === 1 && b.text.trim())
  const title = typeof frontmatter.title === "string" && frontmatter.title.trim() ? frontmatter.title : h1 ? h1.text.trim() : basename(path).normalize("NFC")
  return { frontmatter, blocks, links, tags: [...tags], title: shortened(title) }
}
