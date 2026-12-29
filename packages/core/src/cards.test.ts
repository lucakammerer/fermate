import { describe, expect, it } from "vitest"
import { parseCards } from "./cards"
import { assignIds } from "./edit"
import { maskUnlinkable, parseNote } from "./markdown"

const cards = (src: string) => parseCards("n.md", src).map((c) => [c.variant, c.kind, c.front, c.back])

describe("card syntax", () => {
  it("parses each delimiter with the right directions", () => {
    expect(cards("- a >> b")).toEqual([["f", "basic", "a", "b"]])
    expect(cards("- a << b")).toEqual([["b", "basic", "b", "a"]])
    expect(cards("- a <> b").map((c) => c[0])).toEqual(["f", "b"])
    expect(cards("- a :: b").map((c) => c.slice(0, 2))).toEqual([["f", "concept"], ["b", "concept"]])
    expect(cards("- Parent\n  - prop ;; val")).toEqual([["f", "descriptor", "Parent › prop", "val"]])
  })

  it("reads a long row of blanks at once", () => {
    const start = performance.now()
    expect(cards(`- a${" ".repeat(100_000)}b >> c   ^g-aaaaaa`)).toHaveLength(1)
    expect(performance.now() - start).toBeLessThan(1500)
  })

  it("reads a note with a large image in its text", () => {
    const image = `![](data:image/png;base64,${"A".repeat(12_000_000)})`
    expect(cards(`- ${image} >> b`)).toEqual([["f", "basic", image, "b"]])
  })

  const row = (piece: string) => piece.repeat(100_000 / piece.length)
  it.each([
    ["brackets", row("[")],
    ["wikilinks that nothing closes", row("[[a ")],
    ["links that nothing closes", row("[a](b")],
    ["links with titles that nothing closes", row('[a](b "')],
    ["clozes that nothing closes", row("{{a ")],
    ["comments that nothing closes", row("<!-- ")],
    ["addresses that nothing closes", row("<http:")],
    ["backticks that nothing closes", `${"`".repeat(20_001)}b${row(" a")}`],
    ["lines with links", row("[[a]] [b](c.md)\n")],
    ["lines with cards", row("- a >> b\n")],
    ["fences that nothing closes", row("```a\n")],
  ])("reads a long row of %s quickly", (_, text) => {
    // With `$$` in it, every line is also read as a part of a formula.
    for (const source of [text, `$$ a\n${text}`]) {
      const start = performance.now()
      const ids = parseCards("n.md", source).map((c) => c.tempId)
      assignIds("n.md", source, ids)
      maskUnlinkable(source)
      expect(performance.now() - start).toBeLessThan(1500)
    }
  })

  it("cuts long text above a card between two characters, and keeps the key of the card", () => {
    const key = parseCards("n.md", "# Cell\n- a ;; b")[0].key
    const [card] = parseCards("n.md", `# a${"🧠".repeat(150)}\n- a ;; b`)
    const above = `a${"🧠".repeat(99)}…`
    expect([card.key, card.context, card.front]).toEqual([key, above, `${above} › a`])
  })

  it("cuts long text above a card before a formula, code or bold text and not in it", () => {
    const start = "word ".repeat(38)
    for (const end of ["$f(x) = \\frac{1}{2}$ b", "`code and more` b", "**bold and more** b", "*a **bold** word* b", "==a== ~~more~~ b", "[[A note|and its name]]"]) {
      const [card] = parseCards("n.md", `- ${start}${end}\n  - a ;; b`)
      expect(card.front.replace("==a== ", ""), end).toBe(`${start}… › a`)
    }
    // Signs that nothing closes are only text.
    const [card] = parseCards("n.md", `- 2 * 3 *4 snake_case ${start}\n  - a ;; b`)
    expect(card.front).toMatch(/word w?o?r?d?… › a$/)
  })

  it("collects children as multi-line and ordered list answers", () => {
    expect(cards("- Q >>>\n  - one\n  - two\n- next")).toEqual([["f", "basic", "Q", "- one\n- two"]])
    expect(cards("- Q >>1.\n\t- one\n\t- two")).toEqual([["f", "list", "Q", "1. one\n2. two"]])
    expect(cards("- Q <><\n  - x").map((c) => c[0])).toEqual(["f", "b"])
  })

  it("ignores delimiters inside code, math, links and code blocks", () => {
    expect(cards("- `a >> b` is a shift")).toEqual([])
    expect(cards("- $a << b$ and [[x::y]] and https://a.b/c::d")).toEqual([])
    expect(cards('- [a](<b >> c.md>) and [a](b.pdf "c >> d")')).toEqual([])
    expect(cards("```\na >> b\n```")).toEqual([])
    expect(cards("- `std::vector` :: a dynamic array")).toEqual([["f", "concept", "`std::vector`", "a dynamic array"], ["b", "concept", "a dynamic array", "`std::vector`"]])
  })

  it("makes one cloze card per group and keeps others visible", () => {
    const c = parseCards("n.md", "- {{A}} and {{B}} and {{c1::C}}")
    expect(c.map((x) => x.variant)).toEqual(["c1", "c2"])
    expect(c[0].front).toBe('<mark class="cloze">[…]</mark> and B and <mark class="cloze">[…]</mark>')
    expect(c[1].front).toContain("A and")
  })

  it("keys cards by block id and keeps it out of the text", () => {
    const [c] = parseCards("n.md", "- a >> b ^g-abc123\n")
    expect(c.key).toBe("g-abc123:f")
    expect(c.back).toBe("b")
  })
  it("survives the inputs that used to break parsing", () => {
    expect(cards("- `{{x}}` is Jinja, the answer is {{42}}").map((c) => c[2])).toEqual(['`{{x}}` is Jinja, the answer is <mark class="cloze">[…]</mark>'])
    expect(cards("$$E=mc^2$$ was found by >> Einstein\n- Q1 >> A1")).toHaveLength(2)
    expect(() => parseCards("n.md", "- see [x](50%.md) >> y")).not.toThrow()
    const keys = parseCards("n.md", "- Mito\n  - Function ;;\n    - energy\n- Ribo\n  - Function ;;\n    - protein").map((c) => c.key)
    expect(new Set(keys).size).toBe(2)
  })

  it("reads a fence on the line of a list item as code", () => {
    const code = "- Q >>>\n  - ```js\n    if (a) {\n      a >> 2\n    }\n    ```\n  - b\n"
    expect(cards(`${code}- c >> d`)).toEqual([
      ["f", "basic", "Q", "- ```js\n  if (a) {\n    a >> 2\n  }\n  ```\n- b"],
      ["f", "basic", "c", "d"],
    ])
    expect(cards("- ~~~\n  a >> 2\n\n  [[b]] :: c\n- c >> d")).toEqual([["f", "basic", "c", "d"]])
    expect(cards("- ```a``` >> b\n- c >> d")).toHaveLength(2)
  })

  it("finds the cards after a formula that starts in a line of text", () => {
    const area = "The area is $$\nx ^2\n+ \\frac{{y}}{2}\n$$"
    const fronts = (src: string) => cards(src).map((c) => c[2])
    for (const formula of [area, `${area} and the volume ${area.slice(12)}`, `- ${area.replace("+", "=")}`, `- ${area.replaceAll("\n", "\n  ")}`, "It is $$ x ^2\n- y\n$$ here", "It is $$ x\n+ y $$"]) {
      expect(fronts(`${formula}\n\nQ >> A`)).toEqual(["Q"])
      expect(fronts(`${formula}\n\nQ >> A\n\n$$\nx\n$$\n- R >> B\n\n${formula}\n- S >> C`)).toEqual(["Q", "R", "S"])
    }
    expect(cards("Area? >> It is $$\nx ^2\n- y\n$$ ^g-a\n- Q >> A").map((c) => c[3])).toEqual(["It is $$\nx ^2\n- y\n$$", "A"])
  })

  it("ends a formula that is a block of its own where it is closed", () => {
    const area = "$$\nx ^2\n+ y\n$$ where x is the side"
    const nested = area.replaceAll("\n", "\n  ")
    for (const src of [area, area.replace("+", "\n+"), `${area} and $$\n- z\n$$`, `- ${nested}`, `- It is\n  ${nested}`])
      expect(cards(`${src}\n\nQ >> A`), src).toEqual([["f", "basic", "Q", "A"]])
    expect(cards(`- What? >>\n  ${nested}\n- Q >> A`).map((c) => c[3])).toEqual([area, "A"])
    for (const formula of ["$$\nx\n+ y\n$$", "$$ x\n= y $$", "$$\nx\n\ny\n$$", "$$\nx\n$$ and $$\ny\n$$"]) expect(cards(`${formula} >> area`).map((c) => c[2])).toEqual([formula])
    for (const formula of ["$$\nx $$", "$$\nx\n\ny $$", "$$\nx\n\ny $$\n$$\nx\n\ny $$", "$$x$$", "$$\na >> b\nc >> d\n$$"]) expect(cards(`${formula}\nQ >> A`)).toEqual([["f", "basic", "Q", "A"]])
    expect(cards("$$\nx\n\ny $$\nthe\narea >> A").map((c) => c[2])).toEqual(["the\narea"])
  })

  it("reads a formula with an empty line in a list item whole", () => {
    const area = "$$\nx ^2\n\n+ y\n$$"
    const nested = area.replace(/\n(?!\n)/g, "\n  ")
    for (const [end, back] of [["", ""], [" ^g-1abc", ""], [" where x is the side", " where x is the side"], ["\n  or so", "\nor so"]]) {
      for (const [start, front] of [["- Q >>\n  ", "Q"], ["- Q >> ", "Q"], ["- P\n\n  - S\n- Q >>\n  ", "Q"]]) {
        const src = `${start}${nested}${end}`
        expect(cards(`${src}\n- R >> B\n\n${src}\n\n$$\nz\n$$\n\nT >> C`).map((c) => c.slice(2)), src).toEqual([[front, area + back], ["R", "B"], [front, area + back], ["T", "C"]])
      }
    }
    expect(cards(`- ${nested} >> area`).map((c) => c[2])).toEqual([area])
    for (const [src, back] of [
      ["- Q >>\n  $$\n  x\n\n  y\n  $$\n- it costs $$", "$$\nx\n\ny\n$$"],
      ["- Q >>\n  $$\n  x\n  $$\n\n  $$ or", "$$\nx\n$$"],
      ["- Q >> It is $$\n  + y\n  $$\n\n  $$ or", "It is $$\n+ y\n$$"],
      ["- Q >>\n  $$\n  x\n  $$\nIt is $$\nx\n$$\n\n$$ is the shell", "$$\nx\n$$"],
      ["- P\n  - Q >>\n    $$\n\n  $$", "$$"],
      ["Q >> It costs $$\n\n  $$", "It costs $$"],
    ])
      expect(cards(src).map((c) => c[3]), src).toEqual([back])
    expect(cards("- Q >> It is $$\n  + y\n  $$\n- R >> $$\n  + z\n  $$\n\n  $$ or").map((c) => c[3])).toEqual(["It is $$\n+ y\n$$", "$$\n+ z\n$$"])
    const src = "- Q >> It is $$\nIt costs $$\n- It costs $$\n$$\n\n    $$"
    expect(cards(src.replace("$$\n$$", () => "$$ ^g-1abc\n$$"))).toEqual(cards(src))
    expect(cards(`- P\n  - Q >>\n    ${nested.replaceAll("\n  ", "\n    ")}\n  - R >> B`).map((c) => c[3])).toEqual([area, "B"])
  })

  it("loses no cards to a single $$ at the start of a line", () => {
    for (const [src, front] of [
      ["$$ is the shell\nQ >> A", "Q"],
      ["$$ is the shell\nQ >> A\n$$ too", "Q"],
      ["$$x$$\nQ >> A\n$$", "Q"],
      ["$$ is the shell\n\nQ >> A\n\nIt costs $$", "Q"],
      ["$$ is the shell\n\nIt costs $$ now >> A", "It costs $$ now"],
      ["$$ is the shell\n\n$$ x\n$$\n\nQ >> A", "Q"],
      ["$$\nx\n\n$$ is the shell\nor more >> A", "or more"],
      ["$$\nx\n\n$$ is the shell >> A", "$$ is the shell"],
      ["$$ x\n= y $$\n$$ is the shell ^g-1abc\nQ >> A", "Q"],
      ["$$ is the shell\n\n$$x$$ is the area >> A", "$$x$$ is the area"],
      ["$$ is the shell\nQ >> $$x$$ ^g-1abc", "Q"],
      ["$$\n- Q >>\n  $$ x\n  = y $$ ^g-1abc", "Q"],
      ["It costs $$\n$$\nx\n$$ >> A", "$$\nx\n$$"],
      ["- It costs\n  $$ or\n  - Q >> A\n  - x $$", "Q"],
      ["$$\nx\n```\na >> b\n```\nQ >> A", "Q"],
      ["- It costs\n  $$\n\n  Q >> A\n\n  $$", "Q"],
      ["- It costs\n  $$\n\nor\n$$\nx\n$$ >> A", "$$\nx\n$$"],
      ["- It costs\n  $$\n\n  $$x$$ >> A", "$$x$$"],
      ["- It costs $$\n\n  $$\n  x\n  $$ >> A", "$$\n  x\n  $$"],
      ["- $$ is the shell\n\n  $$\n  x\n  $$ >> A", "$$\n  x\n  $$"],
      ["- $$x$$ costs $$\n\n  $$\n  x\n  $$ >> A", "$$\n  x\n  $$"],
      ["- It\n  - costs\n    $$\n\n  or\n  $$\n  x\n  $$ >> A", "$$\n  x\n  $$"],
    ])
      expect(cards(src).map((c) => c[2]), src).toEqual([front])
    expect(parseCards("n.md", "$$ is the shell\n# Shells\nQ >> A")[0].context).toBe("Shells")
    expect(parseCards("n.md", "$$ is B >> C\nor D ^g-1abc\n> E").map((c) => [c.key, c.front, c.back])).toEqual([["g-1abc:f", "$$ is B", "C\nor D"]])
    expect(parseCards("n.md", "$$ is the shell\n\n# It costs $$ ^g-1abc\nQ >> A")[0].context).toBe("It costs $$")
  })

  it("reads no code as a part of a formula", () => {
    const area = "$$\nx\n$$"
    for (const src of [
      `${area}\n\n\`\`\`md\n${area}\n\nA block ^my-block\n\`\`\``,
      `${area}\n\n- \`\`\`sh\n  echo $$\n  a >> b\n  a >> b\n  a >> b\n  \`\`\``,
      "$$ is the shell\n\n~~~\nkill $$\n~~~",
      "$$\nx\n\n~~~\n$$ and\n~~~",
    ])
      expect(cards(`${src}\n\nQ >> A`), src).toEqual([["f", "basic", "Q", "A"]])
  })

  it("finds no cards in a grammar that is a formula", () => {
    const grammar = "$$\\begin{aligned}\ne &::= x\nt &::= y\nv &::= z\n\\end{aligned}\n$$"
    const others = "$$\nx\n$$ ^g-1abc\n\n$$\na ::= b\n$$\n\n$$\nx\n\ny\n$$ ^g-2abc\n\n$$ x\n= y $$"
    for (const src of [grammar, grammar.replace("$$", () => "$$\n"), "$$ a ::= b\nc ::= d\ne ::= f\n$$", `${grammar}\n\n${grammar}\n\n${grammar}`, `It is ${others}`]) expect(cards(`${src}\n\nQ >> A`), src).toEqual([["f", "basic", "Q", "A"]])
    for (const [src, fronts] of [
      ["$$ is the shell\n- Q >> A\n- R >> B\n- S >> C\nIt costs $$", ["Q", "R", "S"]],
      ["$$\nQ >> A\n$$\nx\n$$", ["Q"]],
      ["$$\nQ >> A ^g-1abc\n$$", ["Q"]],
    ] as const)
      expect(cards(src).map((c) => c[2]), src).toEqual(fronts)
  })

  it("loses no cards to a single $$ in a line of text", () => {
    for (const [src, count] of [
      ["It costs $$\n- Q >> A\n- {{B}} costs $$", 2],
      ["It costs $$\nQ >> A\n$$\nx\n$$\n- R >> B", 2],
      ["It costs $$\n\nQ >> A\n\n$$\nx\n$$\n\nR >> B", 2],
      ["It costs $$ here\n$$\nx\n\ny\n$$\n\nR >> B", 1],
      ["It costs $$ here\n$$\nx\n$$\n\nR >> B\n\nIt costs $$", 1],
      ["It costs $$ here\n```\n$$\n```\nR >> B", 1],
      ["# Costs $$\n- it\n$$\nx\n$$\nR >> B", 1],
      ["`$$` is the shell\n$$\nx\n$$\nR >> B\n\n$$", 1],
    ] as const)
      expect(cards(src), src).toHaveLength(count)
    const context = (src: string) => parseCards("n.md", src)[0].context
    expect(context("Hotels $$\n- Ritz $$\n  - size ;; big")).toBe("n › Ritz $$")
    expect(context("- Hotels $$\n- Ritz\n  - cost $$\n    - size ;; big")).toBe("n › Ritz › cost $$")
  })

  it("finds properties and cards behind a byte order mark", () => {
    const note = parseNote("n.md", "\uFEFF---\ntitle: Cell\n---\ntext")
    expect(note.title).toBe("Cell")
    expect(note.blocks.map((b) => [b.kind, b.start, b.line])).toEqual([["frontmatter", 0, 0], ["paragraph", 21, 3]])
    expect(parseCards("n.md", "\uFEFF# Cell\n- a >> b")[0].context).toBe("Cell")
  })
})
