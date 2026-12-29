import { EditorState } from "@codemirror/state"
import type { DecorationSet, EditorView, PluginValue } from "@codemirror/view"
import { expect, it } from "vitest"
import { cardHighlighter } from "./highlight"

/** The lines of cards and the marks in them, with only these parts of the note on the screen. */
function highlight(text: string, visibleRanges = [{ from: 0, to: text.length }]) {
  const state = EditorState.create({ doc: text })
  const { create } = cardHighlighter as unknown as { create: (view: EditorView) => PluginValue & { decorations: DecorationSet } }
  const lines: string[] = []
  const marks: string[] = []
  create({ state, visibleRanges } as unknown as EditorView).decorations.between(0, text.length, (from, to) => {
    if (from === to) lines.push(state.doc.lineAt(from).text)
    else marks.push(text.slice(from, to))
  })
  return { lines, marks }
}

it("tells code from cards when the fence is above the screen or folded", () => {
  const text = "# C++\n\n```cpp\ncout << 1;\nstd::vector v;\n```\n\n- Stack >> LIFO\n"
  const to = text.length
  expect(highlight(text, [{ from: text.indexOf("cout"), to }]).lines).toEqual(["- Stack >> LIFO"])
  expect(highlight(text, [{ from: 0, to: "# C++".length }, { from: text.indexOf("\n\n- Stack"), to }]).lines).toEqual(["- Stack >> LIFO"])
})

it("marks cards with a picture, which Live Preview draws in place of its text", () => {
  const text = "- Nucleus >> ![[Cell.png]]\n- Real >> card\n"
  expect(highlight(text, [{ from: 0, to: text.indexOf("![[") }, { from: text.indexOf("]]") + 2, to: text.length }]).lines).toEqual(text.trim().split("\n"))
})

it("marks nothing that never becomes a card", () => {
  const text = "---\nsource: a::b\n---\n> [!note]\n> Nucleus >> DNA\n\n| Term :: x |\n|---|\n\n$$\n\\bar{{x}}\n$$\n\n- ```cpp\n  cout << 1;\n  ```\n- [ ] `a >> b` {{x::y}}\n  more ;; {{z}} ^g-aaaaaa\n"
  expect(highlight(text)).toEqual({ lines: ["- [ ] `a >> b` {{x::y}}", "  more ;; {{z}} ^g-aaaaaa"], marks: ["{{x::y}}", ";;", "{{z}}"] })
})
