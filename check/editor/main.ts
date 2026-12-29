import { redo, undo, undoDepth } from "@codemirror/commands"
import { EditorSelection, EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { foldEffect, foldable } from "@codemirror/language"
import { detectIndent } from "../src/editor/outliner"
import { editorExtensions } from "../src/editor/setup"
import { setText } from "../src/editor/sync"
import "../src/app.css"

let view: EditorView | undefined
const errors: string[] = []
addEventListener("error", (e) => errors.push(e.message))
addEventListener("unhandledrejection", (e) => errors.push(String(e.reason)))
const names = [
  { label: "Goal", detail: "", target: "Goal" },
  { label: "Same", detail: "A", target: "A/Same" },
  { label: "Same", detail: "B", target: "B/Same" },
]
Object.assign(window, {
  mount(text: string, ranges: [number, number][] = [[text.length, text.length]]) {
    view?.destroy()
    errors.length = 0
    view = new EditorView({
      parent: document.querySelector("#host")!,
      state: EditorState.create({
        doc: text,
        extensions: [EditorState.allowMultipleSelections.of(ranges.length > 1), editorExtensions({ indent: detectIndent(text), names: () => names, placeholder: "", env: { path: "Check.md", t: (k: string) => k }, onLink: () => {}, onUp: () => {} } as never)],
      }),
    })
    view.dispatch({ selection: EditorSelection.create(ranges.map(([a, h]) => EditorSelection.range(a, h))) })
    view.focus()
  },
  state: () => ({ doc: view!.state.doc.toString(), sel: view!.state.selection.ranges.map((r) => [r.anchor, r.head]), depth: undoDepth(view!.state), errors: [...errors] }),
  select: (ranges: [number, number][]) => view!.dispatch({ selection: EditorSelection.create(ranges.map(([a, h]) => EditorSelection.range(a, h))) }),
  undo: () => undo(view!),
  redo: () => redo(view!),
  outside: (text: string) => setText(view!, text, false),
  fold(n: number) {
    const line = view!.state.doc.line(n)
    const r = foldable(view!.state, line.from, line.to)
    if (r) view!.dispatch({ effects: foldEffect.of(r) })
  },
  at(pos: number) {
    const c = view!.coordsAtPos(pos)!
    return { x: c.left, y: (c.top + c.bottom) / 2 }
  },
  isMac: /Mac/.test(navigator.platform),
})
document.body.dataset.ready = "1"
