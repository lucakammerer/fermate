import { history, undo } from "@codemirror/commands"
import { EditorState } from "@codemirror/state"
import { expect, test } from "vitest"
import { outsideEdit } from "./sync"

/** A state with the cursor at "|". */
const at = (marked: string) => EditorState.create({ doc: marked.replace("|", ""), selection: { anchor: marked.indexOf("|") }, extensions: history() })
const shown = (s: EditorState) => {
  const { head } = s.selection.main
  return `${s.sliceDoc(0, head)}|${s.sliceDoc(head)}`
}
const edit = (s: EditorState, text: string) => s.update(outsideEdit(s, text, false)).state

test("the cursor stays in its line when others write above and below it", () => {
  for (const [before, after] of [
    ["# A\n\nstart mine|\n", "# A\n\nABOVE\nstart mine|\nBELOW\n"],
    ["a\nb|c\nd\n", "A\nb|c\nD\n"],
    ["a\nstart|", "A\nstart|\nBELOW\n"],
    ["a\n|\nb\n", "a\nNEW\n|\nb\n"],
    ["a\n|", "a\nNEW\n|"],
    ["a\nold line|\n", "a\nold line| longer\n"],
    ["a\nb\nc|\n", "c|\n"],
    ["a\nb|", "a\nb|\nc"],
    ["a\nb|\nc", "a\nb|"],
  ])
    expect(shown(edit(at(before), after.replace("|", "")))).toBe(after)
})

test("undo takes back only what was typed here", () => {
  let s = at("start|\n")
  s = s.update({ changes: { from: 5, insert: " mine" }, selection: { anchor: 10 }, userEvent: "input.type" }).state
  s = edit(s, "ABOVE\nstart mine\nBELOW\n")
  undo({ state: s, dispatch: (tr) => (s = tr.state) })
  expect(s.doc.toString()).toBe("ABOVE\nstart\nBELOW\n")
})

test("the text is always the one from outside", () => {
  let seed = 1
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  const text = () => Array.from({ length: random(7) }, () => ["a", "b", "ab", "", "\n", "\n"][random(6)]).join("\n".repeat(random(2)))
  for (let i = 0; i < 5000; i++) {
    const [old, next] = [text(), text()]
    expect(edit(EditorState.create({ doc: old }), next).doc.toString()).toBe(next)
  }
})

test("a long note that changes everywhere takes no time", () => {
  const lines = (word: string) => Array.from({ length: 20_000 }, (_, i) => `${word} ${i}`).join("\n")
  const start = performance.now()
  expect(edit(EditorState.create({ doc: lines("a") }), lines("b")).doc.toString()).toBe(lines("b"))
  expect(performance.now() - start).toBeLessThan(2000)
})
