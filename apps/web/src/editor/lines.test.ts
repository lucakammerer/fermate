import { Text } from "@codemirror/state"
import { expect, test } from "vitest"
import { keepLineBreaks } from "./lines"

test("an edit keeps the line breaks of all other lines", () => {
  const disk = "# A\r\n\r\n- a\r\n- b\n- c\r- d\r\n- a\r\n"
  const doc = Text.of(disk.split(/\r\n?|\n/)).toString()
  const edit = (from: string, to: string) => keepLineBreaks(disk, doc.replace(from, to))
  expect(edit("", "")).toBe(disk)
  expect(edit("- a\n", "- a\n- a\n")).toBe(disk.replace("- a\r\n", "- a\r\n- a\r\n"))
  expect(edit("- b\n- c\n", "")).toBe(disk.replace("- b\n- c\r", ""))
  expect(edit("- d", "- d\n  - e")).toBe(disk.replace("- d", "- d\r\n  - e"))
  expect(keepLineBreaks(disk, `${doc}x\ny`)).toBe(`${disk}x\r\ny`)
  expect(keepLineBreaks(disk, "")).toBe("")
  expect(keepLineBreaks("a\nb\r\n", "a\nb\nc")).toBe("a\nb\r\nc")
})
