import { describe, expect, it } from "vitest"
import { parseCards } from "./cards"

const cards = (src: string) => parseCards("n.md", src).map((c) => [c.variant, c.kind, c.front, c.back])

describe("card syntax", () => {
  it("parses each delimiter with the right directions", () => {
    expect(cards("- a >> b")).toEqual([["f", "basic", "a", "b"]])
    expect(cards("- a << b")).toEqual([["b", "basic", "b", "a"]])
    expect(cards("- a <> b").map((c) => c[0])).toEqual(["f", "b"])
    expect(cards("- a :: b").map((c) => c.slice(0, 2))).toEqual([["f", "concept"], ["b", "concept"]])
    expect(cards("- Parent\n  - prop ;; val")).toEqual([["f", "descriptor", "Parent › prop", "val"]])
  })

  it("collects children as multi-line and ordered list answers", () => {
    expect(cards("- Q >>>\n  - one\n  - two\n- next")).toEqual([["f", "basic", "Q", "- one\n- two"]])
    expect(cards("- Q >>1.\n\t- one\n\t- two")).toEqual([["f", "list", "Q", "1. one\n2. two"]])
    expect(cards("- Q <><\n  - x").map((c) => c[0])).toEqual(["f", "b"])
  })

  it("ignores delimiters inside code, math, links and code blocks", () => {
    expect(cards("- `a >> b` is a shift")).toEqual([])
    expect(cards("- $a << b$ and [[x::y]] and https://a.b/c::d")).toEqual([])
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

  it("loses no cards to a single $$ at the start of a line", () => {
    for (const [src, front] of [
      ["$$ is the shell\nQ >> A", "Q"],
      ["$$ is the shell\nQ >> A\n$$ too", "Q"],
      ["$$x$$\nQ >> A\n$$", "Q"],
      ["$$ is the shell\n\nQ >> A\n\nIt costs $$", "Q"],
      ["$$ is the shell\n\nIt costs $$ now >> A", "It costs $$ now"],
      ["$$ is the shell\n\n$$ x\n$$\n\nQ >> A", "Q"],
      ["It costs $$\n$$\nx\n$$ >> A", "$$\nx\n$$"],
      ["- It costs\n  $$ or\n  - Q >> A\n  - x $$", "Q"],
      ["$$\nx\n```\na >> b\n```\nQ >> A", "Q"],
    ])
      expect(cards(src).map((c) => c[2]), src).toEqual([front])
    expect(parseCards("n.md", "$$ is the shell\n# Shells\nQ >> A")[0].context).toBe("Shells")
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
    for (const src of [grammar, grammar.replace("$$", () => "$$\n"), `${grammar}\n\n${grammar}\n\n${grammar}`, `It is ${others}`]) expect(cards(`${src}\n\nQ >> A`), src).toEqual([["f", "basic", "Q", "A"]])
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
})
