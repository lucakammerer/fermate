import { findDelimiter, hasCloze } from "@fermate/core"
import { RangeSetBuilder } from "@codemirror/state"
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view"

const line = Decoration.line({ class: "fermate-card" })
const delim = Decoration.mark({ class: "fermate-delim" })
const cloze = Decoration.mark({ class: "fermate-cloze" })
const MARKER = /^\s*(?:[-*+]|\d+[.)])\s+/

function build(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>()
  let fence = false
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const l = view.state.doc.lineAt(pos)
      pos = l.to + 1
      if (/^\s*(```|~~~)/.test(l.text)) fence = !fence
      if (fence) continue
      const off = MARKER.exec(l.text)?.[0].length ?? 0
      const text = l.text.slice(off)
      const d = findDelimiter(text)
      const c = hasCloze(text)
      if (!d && !c) continue
      b.add(l.from, l.from, line)
      const marks: [number, number, Decoration][] = []
      if (d) marks.push([d.index, d.index + d.delim.length, delim])
      if (c) for (const m of text.matchAll(/\{\{[\s\S]*?\}\}/g)) marks.push([m.index!, m.index! + m[0].length, cloze])
      marks.sort((x, y) => x[0] - y[0])
      for (const [a, z, deco] of marks) b.add(l.from + off + a, l.from + off + z, deco)
    }
  }
  return b.finish()
}

export const cardHighlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = build(view)
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged) this.decorations = build(u.view)
    }
  },
  { decorations: (v) => v.decorations },
)

export function highlightRendered(el: HTMLElement): void {
  for (const li of Array.from(el.querySelectorAll<HTMLElement>("li, p"))) {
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
