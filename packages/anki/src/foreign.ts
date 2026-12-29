import { hasCloze, literal, parseCards } from "@fermate/core"

export interface Model {
  name: string
  type: number
  flds: { name: string; ord: number }[]
  tmpls: { ord: number; name?: string; qfmt?: string; afmt?: string }[]
}

export interface ForeignNote {
  id: string
  model?: Model
  values: string[]
  tags: string[]
  deck: string
  /** Which cards the note has in Anki. */
  ords: number[]
  /** The Markdown for a file of the package. */
  embed: (name: string) => string
}

export interface ConvertedNote {
  lines: string[]
  /** The key of each card that Fermate finds in the lines. */
  keys: Map<number, string>
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }

const decode = (s: string) =>
  s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi, (m, hex?: string, dec?: string, name?: string) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? m
    const code = hex ? parseInt(hex, 16) : Number(dec)
    return code === 160 ? " " : code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m
  })

const stripTags = (s: string) => s.replace(/<[^>]+>/g, "")
const attribute = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)
  return m && decode(m[1] ?? m[2] ?? m[3])
}
/** Spaces next to the mark would show it as text. */
const wrap = (mark: string) => (_m: string, inside: string) => inside.replace(/^((?:\s|&nbsp;|<br\s*\/?>)*)([\s\S]*?)((?:\s|&nbsp;|<br\s*\/?>)*)$/i, (_all, before: string, text: string, after: string) => (text ? `${before}${mark}${text}${mark}${after}` : before + after))

/** Whichever starts first counts: `\(` in code is no formula, as in `s/\(a\)/\1/`. */
const CODE_OR_MATH = /<(pre|code)\b[^>]*>([\s\S]*?)<\/\1>|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\[\$\]([\s\S]+?)\[\/\$\]|\[\$\$\]([\s\S]+?)\[\/\$\$\]/gi

/** A field of Anki as Markdown. Its lines stay lines. */
export function fieldToMarkdown(html: string, embed: ForeignNote["embed"]): string {
  const kept: string[] = []
  const keep = (s: string) => `\uE000${kept.push(s) - 1}\uE001`
  const code = (s: string) => {
    const text = decode(stripTags(s.replace(/<br\s*\/?>|<\/div>|<\/p>/gi, "\n")))
    // An image or a line break inside of the marks would be text.
    return text.replace(/(\uE000\d+\uE001\s*)|[^\n\uE000]+/g, (part, image?: string) => {
      const line = part.replace("\uE002", "")
      const l = line.trimEnd() || (line === part ? "" : line)
      return image || !l ? line : `${keep(l.includes("`") ? `\`\` ${l} \`\`` : `\`${l}\``)}${line.slice(l.length)}`
    })
  }
  const math = (s: string, mark: string) => {
    const images = s.match(/\uE000\d+\uE001/g) ?? []
    const formula = decode(stripTags(s.replace(/<br\s*\/?>|\uE000\d+\uE001/gi, " "))).replace(/\s+/g, " ").trim()
    return [...(formula ? [keep(`${mark}${formula}${mark}`)] : []), ...images].join(" ")
  }
  const lists: number[] = []
  let text = html
    .replace(/<!--[\s\S]*?-->|<(style|script)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const src = attribute(tag, "src")
      return src ? keep(/^(https?|data):/i.test(src) ? `![](${src})` : embed(src)) : ""
    })
    .replace(CODE_OR_MATH, (_m, tag: string | undefined, s: string, a?: string, b?: string, c?: string, d?: string) => {
      if (tag) return tag.toLowerCase() === "pre" ? `\n${code(s.replace(/^\n/, ""))}\n` : code(s)
      return math(a ?? b ?? c ?? d!, a ?? c ? "$" : "$$")
    })
    .replace(/\[sound:([^\]]+)\]/g, (_m, name: string) => keep(embed(decode(name))))
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, (tag, label: string) => {
      const href = attribute(tag.slice(0, tag.indexOf(">") + 1), "href")
      return href && /^\w+:/.test(href) ? `${keep("[")}${label}${keep(`](${href.replace(/[\s()]/g, encodeURIComponent).replace(/\(/g, "%28").replace(/\)/g, "%29")})`)}` : label
    })
    .replace(/<(?:b|strong)(?:\s[^>]*)?>([\s\S]*?)<\/(?:b|strong)>/gi, wrap("**"))
    .replace(/<(?:i|em)(?:\s[^>]*)?>([\s\S]*?)<\/(?:i|em)>/gi, wrap("*"))
    .replace(/<(\/?)(sub|sup|u|s)(?:\s[^>]*)?>/gi, (_m, end: string, name: string) => keep(`<${end}${name.toLowerCase()}>`))
    .replace(/<(\/?)(ol|ul|li)\b[^>]*>/gi, (_m, end: string, name: string) => {
      if (name.toLowerCase() === "li") return end || !lists.length ? "\n" : lists.at(-1)! < 0 ? "\n• " : `\n${++lists[lists.length - 1]}\\. `
      if (end) lists.pop()
      else lists.push(name.toLowerCase() === "ol" ? 0 : -1)
      return "\n"
    })
    .replace(/<\/t[dh]>\s*<t[dh]\b[^>]*>/gi, " | ")
    .replace(/<br\s*\/?>|<\/?(?:div|p|table|t[hrd]|tbody|thead|h[1-6]|hr|blockquote|section|dl|dt|dd)\b[^>]*>/gi, "\n")
  text = decode(stripTags(text)).replace(/<(?=[a-z/!])/gi, "\\<")
  return text
    .replace(/\s*\n\s*/g, "\n")
    .trim()
    .replace(/\n(?:([-*+])(?=\s)|(\d+)([.)])(?=\s)|(?=```|~~~))/g, (_m, bullet?: string, n?: string, dot?: string) => (bullet ? `\n\\${bullet}` : n ? `\n${n}\\${dot}` : "\n\\"))
    .replace(/\uE000(\d+)\uE001/g, (_m, i: string) => kept[Number(i)])
}

const isBalanced = (s: string) => {
  let depth = 0
  for (const c of s.replace(/\\[{}]/g, "")) if ((depth += c === "{" ? 1 : c === "}" ? -1 : 0) < 0) return false
  return depth === 0
}

const CLOZE = /\{\{c(\d+)::([\s\S]*?)(?:::([^}]*))?\}\}/g

/** Fermate has no cloze inside of a cloze. The outer one keeps the whole text. */
function flattenClozes(html: string): string {
  const parts: string[] = []
  const open: number[] = []
  let at = 0
  for (const { 0: mark, index } of html.matchAll(/\{\{c\d+::|\}\}/g)) {
    parts.push(html.slice(at, index))
    at = index + mark.length
    if (mark !== "}}") open.push(parts.length)
    else if (open.length > 1) {
      const [, ...inner] = parts.splice(open.pop()!)
      parts.push(inner.join("").split("::", 1)[0])
      continue
    } else open.pop()
    parts.push(mark)
  }
  return parts.join("") + html.slice(at)
}

/** Fermate finds no cloze inside of code or math, so these go into the cloze. */
function moveClozesOut(html: string): string {
  return html.replace(CODE_OR_MATH, (m, tag?: string, text?: string) => {
    if (tag) {
      const pieces = text!.split(CLOZE)
      const isPre = tag.toLowerCase() === "pre"
      const code = (s: string, i: number) => {
        // Spaces between a line break and a cloze are an indent, which has to stay.
        const isIndent = i % 4 === 0 && i < pieces.length - 1 && (/\n|<br\b|<\/(?:div|p)>/i.test(s) || (isPre && !i))
        return isIndent ? `<code>${s}\uE002</code>` : s.trim() ? `<code>${s}</code>` : s
      }
      if (pieces.length === 1) return m
      const out = pieces.map((p, i) => (i % 2 === 0 ? code(p, i) : i % 4 === 1 ? `{{c${p}::` : p ? `::${p}}}` : "}}")).join("")
      return isPre ? `\n${out}\n` : out
    }
    const [, open, inside, close] = /^(\\.|\[\$+\])([\s\S]*?)(\\.|\[\/\$+\])$/.exec(m)!
    // Text, number, hidden, hint, text and so on.
    const pieces = inside.split(CLOZE)
    if (pieces.length === 1) return m
    const formula = (s: string) => (s.trim() ? `${open}${s}${close}` : s)
    const hint = (s?: string) => (s ? `::${s}` : "")
    if (pieces.every((p, i) => i % 4 === 1 || i % 4 === 3 || (isBalanced(p) && !(i % 4 === 0 && /[\^_]\s*$/.test(p))))) {
      let out = formula(pieces[0])
      for (let i = 1; i < pieces.length; i += 4) out += `{{c${pieces[i]}::${formula(pieces[i + 1])}${hint(pieces[i + 2])}}}${formula(pieces[i + 3])}`
      return out
    }
    return `{{c${pieces[1]}::${open}${pieces.filter((_p, i) => i % 4 === 0 || i % 4 === 2).join("")}${close}}}`
  })
}

const isEmpty = (html: string) => !stripTags(html.replace(/<img\b/gi, "x<")).replace(/&nbsp;/g, "").trim()

/** Takes the conditions out of a template. */
function resolve(format: string, fields: Map<string, string>): string {
  let out = format
  for (let before = ""; before !== out; ) {
    before = out
    out = out.replace(/\{\{([#^])([^{}]+)\}\}((?:(?!\{\{[#^])[\s\S])*?)\{\{\/\2\}\}/g, (_m, kind: string, name: string, inside: string) => (isEmpty(fields.get(name.trim()) ?? "") === (kind === "^") ? inside : ""))
  }
  return out
}

/** One side of a card. The fields that it shows are added to `used`. */
function render(side: "front" | "back", format: string, fields: Map<string, string>, other: Record<string, string>, used: Set<string>): string {
  return format.replace(/\{\{([^{}]+)\}\}/g, (_m, tag: string) => {
    const filters = tag.split(":").map((f) => f.trim())
    const name = filters.pop()!
    // The first shows an empty box, the second only a button.
    if (side === "front" && (filters.includes("type") || filters.includes("hint"))) return ""
    if (filters.some((f) => f.startsWith("tts"))) return ""
    if (fields.has(name)) used.add(name)
    return fields.get(name) ?? other[name] ?? ""
  })
}

const INDENT = "  "
/** The other lines of a list item. */
const inItem = (text: string) => text.replace(/\n/g, `\n${INDENT}`)

/** A note of any note type of Anki. */
export function convertNote(note: ForeignNote): ConvertedNote {
  const { model, values, id, embed } = note
  const names = model?.flds.length ? [...model.flds].sort((a, b) => a.ord - b.ord).map((f) => f.name) : values.map((_v, i) => `Field ${i + 1}`)
  const fields = new Map(names.map((name, i) => [name, values[i] ?? ""]))
  const used = new Set<string>()
  const markdown = (html: string) => fieldToMarkdown(html, embed)
  const keys = new Map<number, string>()
  const lines: string[] = []

  if (model?.type === 1) {
    const [, field = names[0]] = /\{\{(?:[^{}]*:)?cloze:([^{}]+)\}\}/.exec(model.tmpls[0]?.qfmt ?? "") ?? []
    used.add(field)
    const html = fields.get(field) ?? ""
    const text = /\{\{c\d+::image-occlusion:/.test(html)
      ? "Image occlusion"
      : markdown(moveClozesOut(flattenClozes(html))).replace(CLOZE, (_m, n: string, hidden: string, hint?: string) => `{{c${n}::${hidden}}}${hint?.trim() ? ` (${hint.trim()})` : ""}`)
    lines.push(`- ${inItem(text)} ^${id}`)
    const shown = [...(model.tmpls[0]?.afmt ?? "").matchAll(/\{\{([^{}]+)\}\}/g)].map((m) => m[1].split(":").pop()!.trim())
    for (const [name, value] of fields) {
      if (used.has(name) || !shown.includes(name)) continue
      used.add(name)
      const extra = literal(markdown(value))
      if (extra) lines.push(`${INDENT}- ${extra.replace(/\n/g, `\n${INDENT}${INDENT}`)}`)
    }
    for (const ord of note.ords) keys.set(ord, `${id}:c${ord + 1}`)
  } else {
    const templates = model?.tmpls.length ? model.tmpls : [{ ord: 0 }]
    const other = { Tags: note.tags.join(" "), Deck: note.deck, Subdeck: note.deck.split("::").pop()!, Type: model?.name ?? "" }
    const cards = templates.flatMap((t) => {
      if (!note.ords.includes(t.ord)) return []
      const show = (side: "front" | "back", format: string) => markdown(render(side, format, fields, { ...other, Card: t.name ?? "" }, used))
      const answer = resolve(t.afmt ?? names.slice(1).map((n) => `{{${n}}}`).join("<br>"), fields)
      // What stands before the line is mostly the question once more.
      const back = answer.split(/<hr[^>]*\bid\s*=\s*["']?answer\b[^>]*>/i)
      return [{ ord: t.ord, front: literal(show("front", resolve(t.qfmt ?? `{{${names[0]}}}`, fields))), back: show("back", back.length > 1 ? back.slice(1).join("<br>") : answer) }]
    })
    const plain = (s: string) => (hasCloze(s) ? literal(s) : s)
    const [first, second] = cards
    if (cards.length === 2 && cards.every((c, i) => c.ord === i) && first.front === literal(second.back) && literal(first.back) === second.front) {
      lines.push(`- ${inItem(first.front)} <> ${inItem(second.front)} ^${id}`)
      keys.set(first.ord, `${id}:f`).set(second.ord, `${id}:b`)
    } else {
      cards.forEach((c) => {
        const block = c.ord ? `${id}-${c.ord + 1}` : id
        lines.push(`- ${inItem(c.front)}${c.back ? ` >> ${inItem(plain(c.back))}` : ""} ^${block}`)
        keys.set(c.ord, `${block}:f`)
      })
    }
    if (!cards.length) {
      used.add(names[0])
      lines.push(`- ${inItem(literal(markdown(values[0] ?? "")))} ^${id}`)
    }
  }

  for (const [name, value] of fields) {
    const text = used.has(name) ? "" : literal(markdown(value))
    if (text) lines.push(`${INDENT}- ${literal(name)}: ${text.replace(/\n/g, `\n${INDENT}${INDENT}`)}`)
  }
  const tags = note.tags.map((t) => `#${t.replace(/::/g, "/").replace(/[^\p{L}\p{N}_/-]/gu, "-")}`)
  if (tags.length) lines.push(`${INDENT}- ${tags.join(" ")}`)
  const found = new Set(parseCards("", lines.join("\n")).map((c) => c.key))
  for (const [ord, key] of keys) if (!found.has(key)) keys.delete(ord)
  return { lines, keys }
}
