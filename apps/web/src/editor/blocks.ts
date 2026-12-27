import { type Block, displayMath, parseBlocks } from "@gyrus/core"
import { foldEffect, foldedRanges, unfoldEffect } from "@codemirror/language"
import { type EditorState, type Range, StateEffect, StateField, type Text } from "@codemirror/state"
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view"
import katex from "katex"
import { renderMarkdown } from "../lib/render"

export class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
  ) {
    super()
  }
  eq(o: MathWidget) {
    return o.tex === this.tex && o.display === this.display
  }
  toDOM() {
    const el = document.createElement(this.display ? "div" : "span")
    el.className = this.display ? "cm-math-block" : "cm-math"
    katex.render(this.tex, el, { throwOnError: false, displayMode: this.display })
    return el
  }
  ignoreEvent() {
    return false
  }
}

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

interface Note {
  source: string
  blocks: Block[]
  math: { start: number; end: number }[]
}

const notes = new WeakMap<Text, Note>()

/** The note as the parser reads it, once per change. */
export function readNote(doc: Text): Note {
  let note = notes.get(doc)
  if (!note) {
    const source = doc.toString()
    const blocks = parseBlocks(source)
    note = { source, blocks, math: displayMath(source, blocks) }
    notes.set(doc, note)
  }
  return note
}

/** What can be drawn in place of whole lines or of a formula in them. */
function widgets(doc: Text): Range<Decoration>[] {
  const { source, math } = readNote(doc)
  const lines = source.split("\n")
  const out: Range<Decoration>[] = []
  let n = 1
  if (doc.lines > 1 && lines[0] === "---") {
    for (let i = 2; i <= Math.min(doc.lines, 200); i++) {
      if (/^(---|\.\.\.)$/.test(lines[i - 1])) {
        const pairs: [string, string][] = []
        for (const l of lines.slice(1, i - 1)) {
          const m = /^([\w-]+):\s*(.*)$/.exec(l)
          if (m) pairs.push([m[1], m[2].replace(/^["']|["']$/g, "")])
          else if (pairs.length && /^\s+-\s+/.test(l)) pairs[pairs.length - 1][1] += ` ${l.trim().slice(2)}`
        }
        out.push(Decoration.replace({ widget: new Properties(pairs), block: true }).range(0, doc.line(i).to))
        n = i + 1
        break
      }
    }
  }
  let fence = false
  for (; n < doc.lines; n++) {
    if (/^\s*(```|~~~)/.test(lines[n - 1])) fence = !fence
    if (fence || !/^\s*\|/.test(lines[n - 1]) || !/^\s*\|?\s*:?-{3,}/.test(lines[n])) continue
    const from = doc.line(n).from
    while (n < doc.lines && /^\s*\|/.test(lines[n])) n++
    const to = doc.line(n).to
    if (math.some((f) => f.start < from && f.end > from)) continue
    out.push(Decoration.replace({ widget: new TableBlock(source.slice(from, to)), block: true }).range(from, to))
  }
  for (const { start, end } of math) {
    const { from } = doc.lineAt(start)
    const { to } = doc.lineAt(end)
    const widget = new MathWidget(source.slice(start + 2, end - 2), true)
    const isAlone = /^\s*$/.test(source.slice(from, start)) && /^([ \t]+\^[A-Za-z0-9-]+)?\s*$/.test(source.slice(end, to))
    out.push(isAlone ? Decoration.replace({ widget, block: true }).range(from, to) : Decoration.replace({ widget }).range(start, end))
  }
  return out
}

/** Leaves out what the selection touches a line of, and what is folded, but not what ends where the fold starts. */
function build(state: EditorState, all: Range<Decoration>[], focused: boolean): DecorationSet {
  const { ranges } = state.selection
  const hidden = focused ? ranges.map((r) => [state.doc.lineAt(r.from).from, state.doc.lineAt(r.to).to]) : []
  foldedRanges(state).between(0, state.doc.length, (from, to) => void hidden.push([from + 1, to]))
  return Decoration.set(all.filter((d) => !hidden.some(([from, to]) => from <= d.to && to >= d.from)), true)
}

const setFocus = StateEffect.define<boolean>()

const focusField = StateField.define<boolean>({
  create: () => false,
  update: (v, tr) => tr.effects.reduce((acc, e) => (e.is(setFocus) ? e.value : acc), v),
})

const decorations = StateField.define<{ all: Range<Decoration>[]; shown: DecorationSet }>({
  create(state) {
    const all = widgets(state.doc)
    return { all, shown: build(state, all, false) }
  },
  update(value, tr) {
    if (!tr.docChanged && !tr.selection && !tr.effects.some((e) => e.is(setFocus) || e.is(foldEffect) || e.is(unfoldEffect))) return value
    const all = tr.docChanged ? widgets(tr.state.doc) : value.all
    return { all, shown: build(tr.state, all, tr.state.field(focusField)) }
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.shown),
})

export const blockWidgets = [focusField, decorations, EditorView.focusChangeEffect.of((_s, focusing) => setFocus.of(focusing))]
