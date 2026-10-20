import { type EditorState, type Range, StateEffect, StateField } from "@codemirror/state"
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view"
import katex from "katex"
import { renderMarkdown } from "../lib/render"

class TableBlock extends WidgetType {
  constructor(readonly md: string) {
    super()
  }
  eq(o: TableBlock) {
    return o.md === this.md
  }
  toDOM() {
    const el = document.createElement("div")
    el.className = "cm-table card-body"
    el.innerHTML = renderMarkdown(this.md)
    return el
  }
  ignoreEvent() {
    return false
  }
}

class MathBlock extends WidgetType {
  constructor(readonly tex: string) {
    super()
  }
  eq(o: MathBlock) {
    return o.tex === this.tex
  }
  toDOM() {
    const el = document.createElement("div")
    el.className = "cm-math-block"
    katex.render(this.tex, el, { throwOnError: false, displayMode: true })
    return el
  }
  ignoreEvent() {
    return false
  }
}

class Properties extends WidgetType {
  constructor(readonly pairs: [string, string][]) {
    super()
  }
  eq(o: Properties) {
    return JSON.stringify(o.pairs) === JSON.stringify(this.pairs)
  }
  toDOM() {
    const el = document.createElement("dl")
    el.className = "cm-properties"
    for (const [k, v] of this.pairs) {
      el.append(Object.assign(document.createElement("dt"), { textContent: k }), Object.assign(document.createElement("dd"), { textContent: v }))
    }
    return el
  }
  ignoreEvent() {
    return false
  }
}

function build(state: EditorState, focused: boolean): DecorationSet {
  const out: Range<Decoration>[] = []
  const doc = state.doc
  const touches = (from: number, to: number) => focused && state.selection.ranges.some((r) => r.from <= to && r.to >= from)
  let n = 1
  if (doc.lines > 1 && doc.line(1).text === "---") {
    for (let i = 2; i <= Math.min(doc.lines, 200); i++) {
      if (/^(---|\.\.\.)$/.test(doc.line(i).text)) {
        const from = doc.line(1).from
        const to = doc.line(i).to
        if (!touches(from, to)) {
          const pairs: [string, string][] = []
          for (let j = 2; j < i; j++) {
            const m = /^([\w-]+):\s*(.*)$/.exec(doc.line(j).text)
            if (m) pairs.push([m[1], m[2].replace(/^["']|["']$/g, "")])
            else if (pairs.length && /^\s+-\s+/.test(doc.line(j).text)) pairs[pairs.length - 1][1] += ` ${doc.line(j).text.trim().slice(2)}`
          }
          out.push(Decoration.replace({ widget: new Properties(pairs), block: true }).range(from, to))
        }
        n = i + 1
        break
      }
    }
  }
  let fence = false
  for (; n <= doc.lines; n++) {
    const line = doc.line(n)
    if (/^\s*(```|~~~)/.test(line.text)) fence = !fence
    if (fence) continue
    if (/^\s*\|/.test(line.text) && n < doc.lines && /^\s*\|?\s*:?-{3,}/.test(doc.line(n + 1).text)) {
      let m = n + 1
      while (m < doc.lines && /^\s*\|/.test(doc.line(m + 1).text)) m++
      const to = doc.line(m).to
      if (!touches(line.from, to)) out.push(Decoration.replace({ widget: new TableBlock(doc.sliceString(line.from, to)), block: true }).range(line.from, to))
      n = m
      continue
    }
    if (!/^\s*\$\$\s*$/.test(line.text)) continue
    for (let m = n + 1; m <= doc.lines; m++) {
      if (/^\s*\$\$\s*$/.test(doc.line(m).text)) {
        const to = doc.line(m).to
        if (!touches(line.from, to)) out.push(Decoration.replace({ widget: new MathBlock(doc.sliceString(line.to + 1, doc.line(m).from - 1)), block: true }).range(line.from, to))
        n = m
        break
      }
    }
  }
  return Decoration.set(out, true)
}

const setFocus = StateEffect.define<boolean>()

const focusField = StateField.define<boolean>({
  create: () => false,
  update: (v, tr) => tr.effects.reduce((acc, e) => (e.is(setFocus) ? e.value : acc), v),
})

const decorations = StateField.define<DecorationSet>({
  create: (state) => build(state, false),
  update(value, tr) {
    if (tr.docChanged || tr.selection || tr.effects.some((e) => e.is(setFocus))) return build(tr.state, tr.state.field(focusField))
    return value
  },
  provide: (f) => EditorView.decorations.from(f),
})

export const blockWidgets = [focusField, decorations, EditorView.focusChangeEffect.of((_s, focusing) => setFocus.of(focusing))]
