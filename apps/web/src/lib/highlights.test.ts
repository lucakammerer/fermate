import { expect, it } from "vitest"
import { parseHighlights } from "./highlights"

it("finds what was marked in this PDF, and the question of a card whose link stands below it", () => {
  const note = "# Lecture\n- Write-back is lazy [[Caches.pdf#page=2]] ^g-a\n- What is a line? >> A block ^g-b\n  - [[Slides/Caches.pdf#page=7]]\n- Other [[Buses.pdf#page=3]]\n"
  expect(parseHighlights(note, "Caches.pdf", "L.md").map((h) => [h.page, h.text, h.line])).toEqual([
    [2, "Write-back is lazy", 1],
    [7, "What is a line? >> A block", 2],
  ])
})
