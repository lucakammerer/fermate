import { type Block, clozeSpans, findDelimiter, isCodeItem, maskInline, parseBlocks } from "@fermate/core"
import type { Text as Doc } from "@codemirror/state"
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view"

const line = Decoration.line({ class: "fermate-card" })
const delim = Decoration.mark({ class: "fermate-delim" })
const cloze = Decoration.mark({ class: "fermate-cloze" })

/** From the whole note, as the screen can start in the middle of code. */
const cardBlocks = (doc: Doc) => parseBlocks(doc.toString()).filter((b) => ["item", "paragraph", "heading"].includes(b.kind) && !isCodeItem(b))

function build({ state: { doc }, visibleRanges }: EditorView, blocks: Block[]): DecorationSet {
  const visible = blocks.filter((b) => visibleRanges.some(({ from, to }) => b.start <= to && b.end >= from))
  const marks = visible.flatMap((b) => {
    const start = b.start + b.marker.length
    const text = doc.sliceString(start, b.end)
    const d = findDelimiter(text)
    const clozes = clozeSpans(maskInline(text)).map((m) => cloze.range(start + m.index, start + m.index + m[0].length))
    return d ? [delim.range(start + d.index, start + d.index + d.delim.length), ...clozes] : clozes
  })
  const lines = new Set(marks.map((m) => doc.lineAt(m.from).from))
  return Decoration.set([...marks, ...[...lines].map((from) => line.range(from))], true)
}

export const cardHighlighter = ViewPlugin.fromClass(
  class {
    blocks: Block[]
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.blocks = cardBlocks(view.state.doc)
      this.decorations = build(view, this.blocks)
    }
    update(u: ViewUpdate) {
      if (u.docChanged) this.blocks = cardBlocks(u.state.doc)
      if (u.docChanged || u.viewportChanged) this.decorations = build(u.view, this.blocks)
    }
  },
  { decorations: (v) => v.decorations },
)

export function highlightRendered(el: HTMLElement): void {
  for (const li of Array.from(el.querySelectorAll<HTMLElement>("li, p"))) {
    if (li.closest("blockquote, .callout")) continue
    const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (!(n.parentElement?.closest("code, .math, ul ul, ol ol") && n.parentElement !== li)) nodes.push(n as Text)
    for (const node of nodes) {
      const m = /(>>>|<<<|<><|>>1\.|<>|>>|<<|::|;;)/.exec(node.data)
      if (!m || node.parentElement?.closest("code")) continue
      const after = node.splitText(m.index)
      after.splitText(m[0].length)
      const span = createSpan({ cls: "fermate-delim", text: m[0] })
      after.replaceWith(span)
      li.addClass("fermate-card")
    }
  }
}
