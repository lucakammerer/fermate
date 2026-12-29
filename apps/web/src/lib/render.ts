import { findDelimiter, parseBlocks } from "@fermate/core"
import katex from "katex"
import { Marked, type MarkedExtension } from "marked"
import { base } from "./base"

const math = (tex: string, display: boolean) => {
  try {
    return katex.renderToString(tex, { displayMode: display, throwOnError: false, output: "html" })
  } catch {
    return escapeHtml(tex)
  }
}

export const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif)$/i
/** The server finds a picture by its name, like the target of a link. */
const picture = (target: string, alt: string) => `<img src="${base}/api/embed?target=${encodeURIComponent(target)}" alt="${escapeHtml(alt)}">`

const TAGS = new Set(
  "a abbr audio b big blockquote br caption center cite code col colgroup dd del details dfn div dl dt em figcaption figure font h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p picture pre q rp rt ruby s samp section small source span strike strong sub summary sup table tbody td tfoot th thead time tr tt u ul var video wbr".split(" "),
)
const ATTRIBUTES = new Set("align alt cite class color colspan controls datetime dir height href lang loop muted open poster reversed rowspan scope span src start title type valign value width".split(" "))
/** Browsers read an address without the blanks in it and with its entities. */
const isSafe = (url: string) => !/^(?:(?:javascript|vbscript):|data:(?!image\/)|[^/?#:]*&(?!amp;)(?:#|\w+;))/i.test(url.replace(/[\0- ]+/g, ""))

function attribute(name: string, written = ""): string {
  const value = written.replace(/^(["'])([^]*)\1$/, "$2")
  if (!ATTRIBUTES.has(name) || (name === "class" && value !== "cloze" && value !== "hl") || (/^(?:cite|href|poster|src)$/.test(name) && !isSafe(value))) return ""
  return ` ${name}${written && `="${value.replace(/["<]/g, (c) => (c === "<" ? "&lt;" : "&quot;"))}"`}`
}

/** HTML in a note keeps the tags and attributes that only show something, and every other tag is shown as text. */
const clean = (html: string): string =>
  html.replace(/<!--[^]*?(?:-->|$)|<(\/?)([a-z][a-z\d]*)((?:"[^"]*"|'[^']*'|[^"'<>])*)>|</gi, (all, slash: string, name: string | undefined, rest: string) => {
    if (!name) return all === "<" ? "&lt;" : ""
    if (!TAGS.has(name.toLowerCase())) return `&lt;${clean(all.slice(1))}`
    if (slash) return `</${name}>`
    const attributes = [...rest.matchAll(/([a-z][a-z\d:-]*)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'<>]+))?/gi)]
    return `<${name}${attributes.map(([, key, value]) => attribute(key.toLowerCase(), value)).join("")}>`
  })

const options: MarkedExtension = {
  gfm: true,
  breaks: true,
  renderer: {
    image: ({ href, text }) => (/^([a-z]+:|\/)/i.test(href) ? false : picture(decode(href), text)),
    html: ({ text }) => clean(text),
    // Of what is in <kbd> or <pre>, marked escapes nothing.
    text: (token) => ("escaped" in token && token.escaped ? clean(token.text) : false),
    link({ href, tokens }) {
      return isSafe(href) ? false : this.parser.parseInline(tokens)
    },
  },
  extensions: [
    {
      name: "mathBlock",
      level: "block",
      start: (src) => src.indexOf("$$"),
      tokenizer(src) {
        const m = /^\$\$([\s\S]+?)\$\$/.exec(src)
        if (m) return { type: "mathBlock", raw: m[0], text: m[1].trim() }
      },
      renderer: (t) => math(t.text, true),
    },
    {
      // marked cuts a paragraph before a formula, but not the text of a list item.
      name: "mathInItem",
      level: "block",
      tokenizer(src) {
        const m = /^((?![ \t]*(?:\$\$|[-*+>#|]|\d+[.)]|```|~~~))(?:[^\n$`]|`[^`\n]+`|\$(?=[^\s$])(?:\\[^\n]|[^$\n\\])*(?<!\s)\$)+)\$\$((?:(?!\n[ \t]*\n)[^])+?|(?:(?!\$\$)[^])+?\n[ \t]*)\$\$/.exec(src)
        if (this.lexer.state.top || !m?.[2].trim() || /\n[ \t]*(?:[-*+]|\d+[.)])[ \t][^\n]*$/.test(m[2])) return
        // Over an empty line, `$$` can also be text above a formula. Only the item with the formula goes on there.
        if (/\n[ \t]*\n/.test(m[2]) && parseBlocks(`- ${src.replace(/\n/g, "\n  ")}`)[0].lineCount < m[0].split("\n").length) return
        return { type: "mathInItem", raw: m[0], text: m[2].trim(), tokens: this.lexer.inlineTokens(m[1]) }
      },
      renderer(t) {
        return this.parser.parseInline(t.tokens ?? []) + math(t.text, true)
      },
    },
    {
      // An id that another program wrote in a line of its own. Those of cards and previews are already removed.
      name: "blockId",
      level: "block",
      start: (src) => src.search(/\n[ \t]*\^[A-Za-z0-9-]+[ \t]*(\n|$)/),
      tokenizer(src) {
        const m = /^\n?[ \t]*\^[A-Za-z0-9-]+[ \t]*(\n|$)/.exec(src)
        if (m) return { type: "blockId", raw: m[0] }
      },
      renderer: () => "",
    },
    {
      name: "mathInline",
      level: "inline",
      start: (src) => src.indexOf("$"),
      tokenizer(src) {
        const m = /^\$(?=\S)((?:\\\$|[^$\n])*?\S|\S)\$/.exec(src)
        if (m) return { type: "mathInline", raw: m[0], text: m[1] }
      },
      renderer: (t) => math(t.text, false),
    },
    {
      name: "highlight",
      level: "inline",
      start: (src) => src.indexOf("=="),
      tokenizer(src) {
        const m = /^==(?=\S)([^=\n]*?\S)==/.exec(src)
        if (m) return { type: "highlight", raw: m[0], text: m[1], tokens: this.lexer.inlineTokens(m[1]) }
      },
      renderer(t) {
        return `<mark class="hl">${this.parser.parseInline(t.tokens ?? [])}</mark>`
      },
    },
    {
      name: "wikilink",
      level: "inline",
      start: (src) => src.indexOf("[["),
      tokenizer(src) {
        const m = /^(!?)\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/.exec(src)
        if (m) return { type: "wikilink", raw: m[0], target: m[2], label: m[3] ?? linkLabel(m[2]), image: m[1] === "!" && IMAGE.test(m[2]) }
      },
      renderer: (t) => t.image ? picture(t.target, t.target) : `<a class="link" data-wikilink="${escapeHtml(t.target)}" href="#">${escapeHtml(t.label)}</a>`,
    },
  ],
}

const marked = new Marked(options)
/** In one line of a note, HTML is text. */
const snippets = new Marked(options, { renderer: { html: ({ text }) => escapeHtml(text) } })

const decode = (s: string) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!)

/** What a link without words of its own says. */
export const linkLabel = (target: string) => target.replace(/(?:\.pdf)?#(?:page=|\^)?/i, " › ")

export function renderMarkdown(md: string): string {
  return marked.parse(md, { async: false })
}

export function renderInline(md: string): string {
  return marked.parseInline(md, { async: false })
}

/** The part of a hit that can be seen in one line: it starts close to the word that was found. */
function nearHit(line: string, lead: number): string {
  const at = line.indexOf("[[[")
  if (at <= lead) return line
  const space = line.indexOf(" ", at - lead)
  return `… ${line.slice(space < 0 || space > at ? at : space + 1)}`
}

/** The line of a card with an arrow in place of the signs between question and answer. */
export function cardLine(line: string): string {
  const d = findDelimiter(line)
  if (!d) return line
  const answer = line.slice(d.index + d.delim.length).trim()
  return line.slice(0, d.index).trimEnd() + (answer && ` → ${answer}`)
}

/** A part of another note, with arrows in its cards. */
export function renderNote(md: string): string {
  let fence = false
  const lines = md.split("\n").map((line) => {
    const isFence = /^\s*(```|~~~)/.test(line)
    if (isFence) fence = !fence
    return fence || isFence ? line : cardLine(line)
  })
  return renderMarkdown(lines.join("\n"))
}

/** For Markdown, the marks around a hit are letters, so they change nothing around them. */
function renderSnippet(s: string): string {
  const md = s
    .replace(/!(?=\[\[(?:\[{3}|[^[]))/g, "")
    .replace(/\[\[\[(?!\[)/g, "\uE002")
    .replace(/\]\]\]/g, "\uE003")
    .replace(/\{\{(?:c\d+::)?|\}\}/g, "")
    .replace(/\[\[(?:[^\]|]+\|)?([^\]]+)\]\]/g, "$1")
    .replace(/\[\[|\]\]/g, "")
  return snippets
    .parseInline(md, { async: false })
    .replace(/<[^>]*>/g, (tag) => tag.replace(/[\uE002\uE003]|%EE%80%8[23]/g, ""))
    .replaceAll("\uE002", "<b>")
    .replaceAll("\uE003", "</b>")
}

const FORMULA = /(?<!\\)(\$\$?)(?=\S)((?:\\.|[^$\\])+)(?<!\s)\1/g
const isTex = (s: string) => /\\[a-z]|[\^_]/i.test(s)

/** One line of a note with the words that were found in bold. The server cuts it at both ends, also inside of a formula. With `lead` the first one stands at most that many letters from the start. */
export function renderHit(snippet: string, lead = Infinity): string {
  const formulas: string[] = []
  const mark = (tex: string, shown: string) => (tex.includes("[[[") ? `[[[${shown}]]]` : shown)
  const line = snippet
    .replace(/^…([^$]*)(?<!\\)\$\$?/, (all, tex: string) => (isTex(tex) ? mark(tex, "…") : all))
    .replace(FORMULA, (_, _signs, tex: string) => mark(tex, `\uE000${formulas.push(math(tex.replace(/\[\[\[|\]\]\]/g, ""), false)) - 1}\uE001`))
    .replace(/(?<!\\)\$\$?(?=\S)([^$]*)…$/, (all, tex: string) => (/^\d/.test(tex) && !isTex(tex) ? all : mark(tex, "…")))
  return renderSnippet(nearHit(cardLine(line), lead)).replace(/\uE000(\d+)\uE001/g, (_, i: string) => formulas[Number(i)])
}
