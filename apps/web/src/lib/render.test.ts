import { expect, it, vi } from "vitest"
import { linkLabel, nearHit, renderMarkdown, renderSnippet } from "./render"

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

it("shows pictures of the vault, also on cards", () => {
  expect(renderMarkdown("![[a b.svg]] and ![x](pics/a%20b.png)").match(/src="[^"]*"/g)).toEqual(['src="/api/embed?target=a%20b.svg"', 'src="/api/embed?target=pics%2Fa%20b.png"'])
  expect(renderMarkdown("![x](https://example.org/a.png)")).toContain('src="https://example.org/a.png"')
  expect(renderMarkdown("![[Caches]]")).toContain('data-wikilink="Caches"')
})

it("asks for pictures below the address of the app", async () => {
  vi.stubGlobal("document", { documentElement: { dataset: { base: "/app/" } } })
  vi.resetModules()
  const below = await import("./render")
  vi.unstubAllGlobals()
  expect(below.renderMarkdown("![[a.svg]]")).toContain('src="/app/api/embed?target=a.svg"')
})

it("shows a hit in the name of a picture without the signs around it", () => {
  expect(renderSnippet("See ![[[[[cache]]]-hierarchy.svg]] and [[Caches|the [[[cache]]] note]]")).toBe("See <b>cache</b>-hierarchy.svg and the <b>cache</b> note")
  expect(renderSnippet("writes it back. [[[[[Caches]]] in a…")).toBe("writes it back. <b>Caches</b> in a…")
})

it("shows a hit from close before the word that was found", () => {
  expect(nearHit("Write-Back → Änderungen werden erst beim [[[Verdrängen]]] geschrieben", 14)).toBe("… erst beim [[[Verdrängen]]] geschrieben")
  expect(nearHit("If $a + b + c + d$ is [[[zero]]]", 14)).toBe("… $a + b + c + d$ is [[[zero]]]")
  expect(nearHit("A [[[cache]]] is small", 14)).toBe("A [[[cache]]] is small")
})
