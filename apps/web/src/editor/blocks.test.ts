import { codeFolding, foldEffect } from "@codemirror/language"
import { EditorState } from "@codemirror/state"
import { type DecorationSet, EditorView } from "@codemirror/view"
import { expect, it } from "vitest"
import { blockWidgets } from "./blocks"

/** What is drawn in place of the text, with the cursor in the first `|` if there is one. */
function drawn(text: string, folded?: { from: number; to: number }): string[] {
  const cursor = text.indexOf("|")
  const doc = text.replace("|", "")
  let state = EditorState.create({ doc, extensions: [blockWidgets, codeFolding()] })
  if (cursor >= 0) {
    const focus = state.facet(EditorView.focusChangeEffect)[0](state, true)
    state = state.update({ selection: { anchor: cursor }, effects: focus ?? [] }).state
  }
  if (folded) state = state.update({ effects: foldEffect.of(folded) }).state
  const out: string[] = []
  const sets = state.facet(EditorView.decorations).filter((d): d is DecorationSet => typeof d !== "function")
  for (const set of sets) set.between(0, doc.length, (from, to) => void out.push(doc.slice(from, to)))
  return out
}

it("draws the formulas of the parser and no card between two of them", () => {
  const area = "$$\nx ^2\n+ y\n$$"
  const own = "$$\nz\n$$"
  expect(drawn(`The area is ${area}\n\nQ >> A\n\n${own}\n\nR >> B`)).toEqual([area, own])
  expect(drawn(`The area is ${area} and the volume ${area} here\n- Q >> A`)).toEqual([area, area])
  expect(drawn(`${area} where x is\n\nQ >> A\n\n${own}`)).toEqual([area, own])
  expect(drawn("- What? >>\n  $$\n  x\n  + y\n  $$ ^g-a\n- It costs $$\n- Q >> A\n- or $$")).toEqual(["  $$\n  x\n  + y\n  $$ ^g-a"])
  expect(drawn("$$ x\n+ y $$\n\n`$$` or $$$$ or $$z$$\n\n$$\nopen")).toEqual(["$$ x\n+ y $$", "$$z$$"])
})

it("shows the source of a formula while the cursor is in one of its lines", () => {
  expect(drawn("The| area is $$\nx\n$$\n\n$$\ny\n$$")).toEqual(["$$\ny\n$$"])
  expect(drawn("The area is $$\nx\n$$ here|\n\nit is $$y$$")).toEqual(["$$y$$"])
  expect(drawn("The area is $$\nx\n$$\n|")).toEqual(["$$\nx\n$$"])
})

it("draws no formula that starts in front of a fold", () => {
  const item = "- $$x$$ is $$\n  y\n  $$\n  - z"
  const from = item.indexOf("\n")
  expect(drawn(item, { from, to: item.length })).toEqual(["$$x$$", item.slice(from)])
})
