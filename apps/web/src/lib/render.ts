import katex from "katex"
import { Marked } from "marked"

const math = (tex: string, display: boolean) => {
  try {
    return katex.renderToString(tex, { displayMode: display, throwOnError: false, output: "html" })
  } catch {
    return tex
  }
}

const marked = new Marked({
  gfm: true,
  breaks: true,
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
        const m = /^!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/.exec(src)
        if (m) return { type: "wikilink", raw: m[0], target: m[1], label: m[2] ?? m[1].replace(/#\^?/, " › ") }
      },
      renderer: (t) => `<a class="link" data-wikilink="${escapeAttr(t.target)}" href="#">${escapeHtml(t.label)}</a>`,
    },
  ],
})

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!)
const escapeAttr = escapeHtml

export function renderMarkdown(md: string): string {
  const clean = md.replace(/\s\^[A-Za-z0-9-]+$/gm, "")
  return marked.parse(clean, { async: false }).replace(/<script[\s\S]*?<\/script>/gi, "").replace(/ on\w+="[^"]*"/gi, "")
}

export function renderInline(md: string): string {
  return marked.parseInline(md, { async: false }).replace(/<script[\s\S]*?<\/script>/gi, "").replace(/ on\w+="[^"]*"/gi, "")
}

export { math as renderMath }

export function renderSnippet(s: string): string {
  return renderInline(
    s
      .replace(/\[\[\[/g, "\u0002")
      .replace(/\]\]\]/g, "\u0003")
      .replace(/\{\{(?:c\d+::)?|\}\}/g, "")
      .replace(/!?\[\[(?:[^\]|]+\|)?([^\]]+)\]\]/g, "$1")
      .replace(/[<>&](?![<>])/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)
      .split("\u0002")
      .join("<b>")
      .split("\u0003")
      .join("</b>"),
  )
}
