import { type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete"
import { foldService, indentUnit } from "@codemirror/language"
import { EditorSelection, type EditorState, type Extension } from "@codemirror/state"
import { type Command, keymap } from "@codemirror/view"
import type { MarkdownConfig } from "@lezer/markdown"

const indentOf = (text: string) => {
  let w = 0
  for (const ch of text) {
    if (ch === " ") w++
    else if (ch === "\t") w += 4 - (w % 4)
    else break
  }
  return w
}

const isItem = (text: string) => /^\s*([-*+]|\d+[.)])(\s|$)/.test(text)

function subtreeEnd(state: EditorState, lineNo: number): number {
  const base = state.doc.line(lineNo)
  const ind = indentOf(base.text)
  let end = lineNo
  for (let n = lineNo + 1; n <= state.doc.lines; n++) {
    const l = state.doc.line(n)
    if (!l.text.trim()) {
      continue
    }
    if (indentOf(l.text) <= ind) break
    end = n
  }
  return end
}

export const frontmatter: MarkdownConfig = {
  defineNodes: ["Frontmatter"],
  parseBlock: [
    {
      name: "Frontmatter",
      before: "HorizontalRule",
      parse(cx, line) {
        if (cx.lineStart !== 0 || line.text !== "---") return false
        const start = cx.lineStart
        while (cx.nextLine()) {
          if (line.text === "---" || line.text === "...") {
            const end = cx.lineStart + line.text.length
            cx.nextLine()
            cx.addElement(cx.elt("Frontmatter", start, end))
            return true
          }
        }
        cx.addElement(cx.elt("Frontmatter", start, cx.lineStart))
        return true
      },
    },
  ],
}

const itemFold = foldService.of((state, from) => {
  const line = state.doc.lineAt(from)
  if (!isItem(line.text) && !/^#{1,6}\s/.test(line.text)) return null
  if (/^#{1,6}\s/.test(line.text)) {
    const level = /^#+/.exec(line.text)![0].length
    let end = line.number
    for (let n = line.number + 1; n <= state.doc.lines; n++) {
      const m = /^(#{1,6})\s/.exec(state.doc.line(n).text)
      if (m && m[1].length <= level) break
      end = n
    }
    while (end > line.number && !state.doc.line(end).text.trim()) end--
    return end > line.number ? { from: line.to, to: state.doc.line(end).to } : null
  }
  const end = subtreeEnd(state, line.number)
  return end > line.number ? { from: line.to, to: state.doc.line(end).to } : null
})

function selectedItemLines(state: EditorState): { first: number; last: number } {
  const r = state.selection.main
  const first = state.doc.lineAt(r.from).number
  let last = state.doc.lineAt(r.to).number
  for (let n = first; n <= last; n++) if (isItem(state.doc.line(n).text)) last = Math.max(last, subtreeEnd(state, n))
  return { first, last }
}

const shiftItems =
  (dir: 1 | -1): Command =>
  (view) => {
    const { state } = view
    const first = state.doc.lineAt(state.selection.main.from)
    if (!isItem(first.text) && state.selection.main.empty) return false
    const unit = state.facet(indentUnit)
    const { first: a, last: b } = selectedItemLines(state)
    const changes = []
    for (let n = a; n <= b; n++) {
      const l = state.doc.line(n)
      if (!l.text.trim()) continue
      if (dir === 1) changes.push({ from: l.from, insert: unit })
      else {
        const m = /^(\t| {1,4})/.exec(l.text)
        if (!m) {
          if (n === a) return true
          continue
        }
        const cut = m[1] === "\t" ? 1 : Math.min(m[1].length, unit === "\t" ? 4 : unit.length)
        changes.push({ from: l.from, to: l.from + cut })
      }
    }
    view.dispatch(state.update({ changes, scrollIntoView: true, userEvent: "indent" }))
    return true
  }

const moveItem =
  (dir: 1 | -1): Command =>
  (view) => {
    const { state } = view
    const { first, last } = selectedItemLines(state)
    const block = state.doc.sliceString(state.doc.line(first).from, state.doc.line(last).to)
    const ind = indentOf(state.doc.line(first).text)
    if (dir === -1) {
      if (first === 1) return true
      let target = first - 1
      while (target > 1 && indentOf(state.doc.line(target).text) > ind && state.doc.line(target).text.trim()) target--
      const from = state.doc.line(target).from
      const to = state.doc.line(last).to
      const above = state.doc.sliceString(from, state.doc.line(first).from - 1)
      const offset = state.selection.main.head - state.doc.line(first).from
      view.dispatch({
        changes: { from, to, insert: `${block}\n${above}` },
        selection: EditorSelection.cursor(from + offset),
        scrollIntoView: true,
        userEvent: "move.line",
      })
    } else {
      if (last === state.doc.lines) return true
      const next = last + 1
      const nextEnd = isItem(state.doc.line(next).text) ? subtreeEnd(state, next) : next
      const from = state.doc.line(first).from
      const below = state.doc.sliceString(state.doc.line(next).from, state.doc.line(nextEnd).to)
      const offset = state.selection.main.head - from
      view.dispatch({
        changes: { from, to: state.doc.line(nextEnd).to, insert: `${below}\n${block}` },
        selection: EditorSelection.cursor(from + below.length + 1 + offset),
        scrollIntoView: true,
        userEvent: "move.line",
      })
    }
    return true
  }

export function outliner(): Extension {
  return [
    itemFold,
    keymap.of([
      { key: "Tab", run: shiftItems(1) },
      { key: "Shift-Tab", run: shiftItems(-1) },
      { key: "Alt-ArrowUp", run: moveItem(-1) },
      { key: "Alt-ArrowDown", run: moveItem(1) },
    ]),
  ]
}

export function detectIndent(text: string): string {
  return /\n\t+[-*+\d]/.test(text) ? "\t" : "  "
}

export function linkCompletion(getNames: () => { label: string; detail: string }[]) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const m = ctx.matchBefore(/\[\[[^\]\n]*$/)
    if (!m) return null
    const after = ctx.state.sliceDoc(ctx.pos, ctx.pos + 2)
    const options: Completion[] = getNames().map((n) => ({
      label: n.label,
      detail: n.detail,
      type: "text",
      apply: after === "]]" ? n.label : `${n.label}]]`,
    }))
    return { from: m.from + 2, options, validFor: /^[^\]\n]*$/ }
  }
}
