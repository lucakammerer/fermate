import { EditorState } from "@codemirror/state"
import { expect, it } from "vitest"
import { idLines } from "./preview"

it("finds the lines with ids to hide, but not those of formulas and code that look the same", () => {
  const doc = "- What? >>\n  $$\n  x ^2\n  $$ ^g-a\n- ```js ^g-b\n  a ^b\n  ```\n\n$$\nx ^2\n$$\n\nr ^2\nis it ^g-c"
  expect([...idLines(EditorState.create({ doc }))]).toEqual([4, 5, 14])
})
