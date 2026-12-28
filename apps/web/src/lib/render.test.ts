import { expect, it } from "vitest"
import { linkLabel, renderMarkdown } from "./render"

it("shows formulas and code whole and hides ids in a line of their own", () => {
  const text = (md: string) => renderMarkdown(md).replace(/<[^>]*>|[^!-~]/g, "")
  for (const formula of ["$$\nx ^2\n+ y\n^3\n$$", "Area\n$$ x ^2\n+ y ^3 $$", "The area is $$\nx ^2\n+ y\n^3\n$$", "- The area is $$\n  x ^2\n  + y\n  ^3\n  $$", "- With `a` and $r$ it is $$\n  x ^2\n  + y\n  ^3\n  $$", "- $$\n  x ^2\n  + y\n  ^3\n  $$", "- The area is $$\n  x ^2\n\n  + y\n  ^3\n  $$"]) {
    expect(text(formula)).toMatch(/x2\+y3$/)
    expect(text(`${formula}\n${formula.startsWith("-") ? "  " : ""}^id-1`)).toBe(text(formula))
  }
  expect(text("```\na ^b\n^c\n```")).toBe("a^b^c")
  expect(text("r ^2")).toBe("r^2")
  expect(text("- one\n  ^id-1\n- two\n\n^id-2\n\nthree\n^id-3")).toBe("onetwothree")
  expect(renderMarkdown("- Hotels $$\n  - Ritz $$")).toMatch(/Hotels \$\$[^]*<li>Ritz \$\$/)
  expect(renderMarkdown("- `$$` or `$$`")).toContain("<code>$$</code> or <code>$$</code>")
  expect(renderMarkdown("- It costs $$\n\n  or $$")).toContain("<p>It costs $$</p>")
  expect(renderMarkdown("- It costs $$\n\n  The area:\n\n  - of a\n\n  $$\n  x\n  $$")).toMatch(/<p>It costs \$\$<\/p>\s*<p>The area:<\/p>\s*<ul>\s*<li>of a<\/li>[^$]*katex[^$]*$/)
  expect(renderMarkdown("- It costs $$\n\n  $$\n  x\n  $$")).toMatch(/<p>It costs \$\$<\/p>[^$]*$/)
})

it("names a link after the file and the place in it", () => {
  expect(["Caches", "Caches#Misses", "Caches#^id-1", "Slides.pdf#page=3", "Slides.pdf"].map(linkLabel)).toEqual(["Caches", "Caches › Misses", "Caches › id-1", "Slides › 3", "Slides.pdf"])
})
