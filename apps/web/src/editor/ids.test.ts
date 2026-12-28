import { insertNewlineContinueMarkup, markdown } from "@codemirror/lang-markdown"
import { deleteCharBackward, deleteCharForward } from "@codemirror/commands"
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state"
import type { Command } from "@codemirror/view"
import { expect, it } from "vitest"
import { keepIds } from "./ids"
import { fromOutside } from "./sync"

/** A note with the cursor at `|`, or with a selection between two of them. */
function open(text: string) {
  const [a, b = "", c] = text.split("|")
  const doc = a + b + (c ?? "")
  let state = EditorState.create({ doc, extensions: [keepIds, markdown()] })
  const target = { dispatch: (tr: { state: EditorState }) => void (state = tr.state) }
  const update = (spec: TransactionSpec) => (state = state.update(spec).state)
  const editor = {
    run: (command: Command) => (command({ state, ...target } as never), editor),
    update: (spec: TransactionSpec) => (update(spec), editor),
    type: (words: string) => {
      for (const ch of words) update({ ...state.replaceSelection(ch), userEvent: "input.type" })
      return editor
    },
    /** The text with the cursor or the selection in it. */
    get text() {
      const { from, to } = state.selection.main
      const all = state.doc.toString()
      return from === to ? `${all.slice(0, from)}|${all.slice(from)}` : `${all.slice(0, from)}|${all.slice(from, to)}|${all.slice(to)}`
    },
  }
  update({ selection: EditorSelection.range(a.length, c === undefined ? a.length : a.length + b.length) })
  return editor
}

it("lets words at the end of a card go in front of its id", () => {
  expect(open("- cell >> power ^g-a|\n- b").text).toBe("- cell >> power| ^g-a\n- b")
  expect(open("- cell >> power ^g-a|\n- b").type("house of it").text).toBe("- cell >> powerhouse of it| ^g-a\n- b")
  // Undo and other programs can leave the cursor behind the id.
  expect(open("- cell >> power| ^g-a").update({ changes: { from: 20, insert: "x y" }, userEvent: "input.type" }).text).toBe("- cell >> power|x y ^g-a")
})

it("keeps the id at its card when a line is split or joined", () => {
  expect(open("- a >> b| ^g-a\n- c").run(insertNewlineContinueMarkup).type("n").text).toBe("- a >> b ^g-a\n- n|\n- c")
  expect(open("- a >> b| ^g-a").update({ changes: { from: 8, insert: "x\n- y" }, userEvent: "input.paste" }).text).toBe("- a >> b|x ^g-a\n- y")
  expect(open("- a >> b| c ^g-a").run(insertNewlineContinueMarkup).text).toBe("- a >> b ^g-a\n- | c")
  expect(open("- |a >> b ^g-a").run(insertNewlineContinueMarkup).text).toBe("-\n- |a >> b ^g-a")
  expect(open("- a >> b ^g-a\n|c d").run(deleteCharBackward).text).toBe("- a >> b|c d ^g-a")
  expect(open("- a >> b ^g-a\n|c d ^g-b").run(deleteCharBackward).text).toBe("- a >> b|c d ^g-a")
  expect(open("- a\n| ^g-b").run(deleteCharBackward).text).toBe("- a|")
})

it("deletes text and not the id behind it", () => {
  expect(open("- a >> b| ^g-a\n- c").run(deleteCharForward).text).toBe("- a >> b| ^g-a\n- c")
  expect(open("- a >>| b ^g-a\n- c").update({ changes: { from: 6, to: 13 }, userEvent: "delete.forward" }).text).toBe("- a >>| ^g-a\n- c")
  expect(open("- a >> |b ^g-a|\n- c").text).toBe("- a >> |b| ^g-a\n- c")
  expect(open("- |a >> b ^g-a|\n- c").type("n").text).toBe("- n|\n- c")
})

it("leaves alone what is no id and what other programs write", () => {
  expect(open("$$\nx ^2|\n$$").type("3").text).toBe("$$\nx ^23|\n$$")
  expect(open("- a >> b| ^g-a").update({ changes: { from: 13, insert: " c" }, annotations: fromOutside.of(true) }).text).toBe("- a >> b| ^g-a c")
})
