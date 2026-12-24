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
})
