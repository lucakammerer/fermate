import { expect, it, vi } from "vitest"
import { linkLabel, renderHit, renderMarkdown } from "./render"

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

it("shows the usual HTML of a note", () => {
  for (const html of [
    '<details open><summary>More</summary>H<sub>2</sub>O, x<sup>2</sup></details>',
    "<kbd>Ctrl</kbd>",
    "<strike>a</strike> <big>a</big> <tt>a</tt>",
    '<time datetime="2026-10-01">a</time>',
    "<section>a</section>",
    "<br>",
    '<img src="https://example.org/a.png?a=1&amp;b=2" alt="A &quot;cell&quot;" width="200">',
    '<img src="data:image/png;base64,AA==">',
    '<td colspan="2" align="center">1</td>',
    '<mark class="cloze">[…]</mark>',
    '<a href="https://example.org/">there</a>',
    '<a href="Q&A.md">there</a>',
  ]) {
    expect(renderMarkdown(html)).toContain(html)
    expect(renderMarkdown(`- a ${html}`)).toContain(html)
  }
  expect(renderMarkdown("a <!-- hidden --> b")).toBe("<p>a  b</p>\n")
  expect(renderMarkdown("a Vec<String> and <kbd>1 < 2 &amp; 3</kbd>")).toBe("<p>a Vec&lt;String> and <kbd>1 &lt; 2 &amp; 3</kbd></p>\n")
})

it("shows HTML as text that could do more than show something", () => {
  for (const html of [
    '<form action="/api/append" method="post"><button name="a">Open</button></form>',
    '| a |\n| --- |\n| <meta http-equiv="refresh" content="0;url=/plan"> |',
    "<style>\n* { display: none }\n</style>",
    "<script>\nalert(1)\n</script>",
    '<p style="position: fixed" class="dialog" id="start" onclick=alert(1)>a</p>',
    "a <kbd><img src=x onerror=alert(1) </kbd>",
    "a <kbd><form action=/plan </kbd>",
    '<img src="x" title="><form>" onerror="alert(1)">',
    "<svg><a href=/plan>",
    '<a href="javascript:alert(1)">a</a> <a href="java&#9;script:alert(1)">a</a> <a href=" javascript:alert(1)">a</a>',
    "[a](javascript:alert(1)) [a](&#106;avascript:alert(1)) <javascript:alert(1)>",
  ]) {
    const tags = renderMarkdown(html).match(/<(?:"[^"]*"|[^">])*>/g)?.join("") ?? ""
    expect(tags, html).not.toMatch(/<(form|button|meta|style|script|svg)|\s(style|class|id|on\w+)=|script:/)
  }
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
  vi.stubGlobal("document", { documentElement: { dataset: { base: "/demo/" } } })
  vi.resetModules()
  const below = await import("./render")
  vi.unstubAllGlobals()
  expect(below.renderMarkdown("![[a.svg]]")).toContain('src="/demo/api/embed?target=a.svg"')
})

it("shows a hit in the name of a picture without the signs around it", () => {
  expect(renderHit("See ![[[[[cache]]]-hierarchy.svg]] and [[Caches|the [[[cache]]] note]]")).toBe("See <b>cache</b>-hierarchy.svg and the <b>cache</b> note")
  expect(renderHit("writes it back. [[[[[Caches]]] in a…")).toBe("writes it back. <b>Caches</b> in a…")
})

it("shows a hit in code, links and addresses as bold and breaks none of them", () => {
  expect(renderHit("a **[[[cell]]]** in `[[[malloc]]](a < b)` & <i>b</i>")).toBe("a <strong><b>cell</b></strong> in <code><b>malloc</b>(a &lt; b)</code> &amp; &lt;i&gt;b&lt;/i&gt;")
  expect(renderHit("[[[[[Cell]]]]] and [the [[[cell]]]]([[[cell]]].pdf)")).toBe('<b>Cell</b> and <a href="cell.pdf">the <b>cell</b></a>')
  expect(renderHit("https://a.b/[[[cell]]]/c")).toBe('<a href="https://a.b/cell/c">https://a.b/<b>cell</b>/c</a>')
  expect(renderHit("See [[[[[Cell]]] membrane|x]] now")).toBe("See x now")
})

it("shows a hit from close before the word that was found", () => {
  expect(renderHit("Write-Back >> Änderungen werden erst beim [[[Verdrängen]]] geschrieben", 14)).toBe("… erst beim <b>Verdrängen</b> geschrieben")
  expect(renderHit("A [[[cache]]] is small", 14)).toBe("A <b>cache</b> is small")
})

it("shows formulas in a hit whole or not at all", () => {
  const text = (hit: string, lead?: number) => renderHit(hit, lead).replace(/<(?!\/?b>)[^>]*>|\u200b/g, "").replace(/\u2212/g, "-")
  expect(text("All of it, if $a + b + c + d$ is [[[zero]]]", 14)).toBe("… if a+b+c+d is <b>zero</b>")
  expect(text("Determinant of a 2x2 [[[matrix]]] >> $\\det \\begin{pmatrix} a & b \\\\ c & d…")).toBe("Determinant of a 2x2 <b>matrix</b> → …")
  expect(text("…\\\\ c & d \\end{pmatrix}$ of a [[[matrix]]] is $ad - bc$")).toBe("… of a <b>matrix</b> is ad-bc")
  expect(text("The value $\\[[[det]]] A$ and $\\[[[det]]] \\begin{pmatrix} a…")).toBe("The value <b>detA</b> and <b>…</b>")
  const matrix = renderHit("A [[[matrix]]] $\\begin{pmatrix} a & b \\end{pmatrix}$")
  expect(matrix).toContain("mtable")
  expect(matrix).not.toMatch(/amp|error/)
  expect(text("It [[[costs]]] $5 and $6, not $x$…")).toBe("It <b>costs</b> $5 and $6, not x…")
  expect(text("…it [[[costs]]] $5 and…")).toBe("…it <b>costs</b> $5 and…")
})
