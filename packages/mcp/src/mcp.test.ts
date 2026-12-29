import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Vault } from "@fermate/core/node"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createMcpServer } from "./index"

let dir: string
let vault: Vault
let client: Client

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean }
  if (r.isError) throw new Error(r.content[0].text)
  return JSON.parse(r.content[0].text)
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "fermate-mcp-"))
  cpSync(join(import.meta.dirname, "../../../demo-vault"), dir, { recursive: true, filter: (s) => !s.includes(".fermate") })
  vault = await Vault.open(dir)
  client = new Client({ name: "test", version: "1" })
  // `crates/mcp/tests/reference.rs` runs these tests with the server in Rust.
  if (process.env.FERMATE_MCP) return client.connect(new StdioClientTransport({ command: process.env.FERMATE_MCP, args: ["--vault", dir] }))
  const [a, b] = InMemoryTransport.createLinkedPair()
  await createMcpServer(vault).connect(a)
  await client.connect(b)
})

afterAll(async () => {
  await client.close()
  await vault.close()
  rmSync(dir, { recursive: true, force: true })
})

describe("mcp tools", () => {
  it("lists all tools", async () => {
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["create", "create_cards", "get_due_cards", "get_study_plan", "grade_card", "quiz", "read", "search", "stats", "update_block"].sort(),
    )
  })

  it("searches and reads notes and blocks", async () => {
    const hits = await call("search", { query: "eigenspace" })
    expect(hits[0].path).toBe("Linear Algebra/03 Eigenvalues.md")
    const note = await call("read", { path: "03 Eigenvalues" })
    expect(note.content).toContain("# Eigenvalues")
    expect(note.cards.length).toBeGreaterThan(5)
    const block = await call("read", { blockId: "g-hl0001" })
    expect(block.text).toContain("temporal locality")
  })

  it("creates notes and cards that the parser picks up", async () => {
    await call("create", { path: "Agent/Scratch", content: "# Scratch\n" })
    await expect(call("create", { path: "Agent/Scratch", content: "x" })).rejects.toThrow()
    const r = await call("create_cards", {
      path: "Agent/Scratch.md",
      heading: "Generated",
      cards: [
        { front: "Capital of France", back: "Paris" },
        { front: "Hund", back: "dog", type: "reverse" },
        { front: "The sun is a {{star}}." },
        { front: "Steps", back: "- one\n- two", type: "multiline" },
      ],
    })
    expect(r.cards.map((c: { back: string }) => c.back)).toEqual(["Paris", "dog", "Hund", 'The sun is a <mark class="cloze">star</mark>.', "- one\n- two"])
    const text = readFileSync(join(dir, "Agent/Scratch.md"), "utf8")
    expect(text).toMatch(/^# Scratch\n\n## Generated\n\n- Capital of France >> Paris \^g-[a-z0-9]{6}\n/)
  })

  it("updates a block and keeps its id", async () => {
    await call("update_block", { blockId: "g-hl0002", text: "Write-back delays the store until eviction." })
    const text = readFileSync(join(dir, "Rechnerarchitektur/Caches in a Nutshell highlights.md"), "utf8")
    expect(text).toContain("- Write-back delays the store until eviction. ^g-hl0002\n")
  })

  it("runs a quiz and grades the card", async () => {
    const q = await call("quiz", {})
    expect(q.card.back).toBeUndefined()
    const grade = () => call("grade_card", { key: q.card.key, rating: "easy", reps: q.card.reps })
    const g = await grade()
    // An agent that got no answer calls again.
    await expect(grade()).rejects.toThrow("Already graded")
    expect(g.state).not.toBe("new")
    vault.loadReviews()
    expect(vault.state(g.key)?.history).toHaveLength(1)
    const due = await call("get_due_cards", { limit: 500 })
    expect(due.some((c: { key: string }) => c.key === g.key)).toBe(false)
  })

  it("reports plan and stats", async () => {
    const plan = await call("get_study_plan")
    expect(plan.courses.map((c: { title: string }) => c.title)).toEqual(["Linear Algebra", "Rechnerarchitektur"])
    // The quiz has graded a card outside this course.
    expect((await call("stats")).reviewsToday).toBe(1)
    const stats = await call("stats", { course: "Linear Algebra" })
    expect(stats.reviewsToday).toBe(0)
    expect(stats.heatmap).toHaveLength(30)
  })

  it.each([
    ["list item", "- Rule of three >> destructor,\n  copy constructor,\n  copy assignment ^rule\n  - child\n- next\n"],
    ["paragraph", "One line\nand another\n  and a third ^rule\n\nnext\n"],
    ["heading", "## Three rules ^rule\n\nnext\n"],
    ["task with Windows line endings", "- [x] One line\r\n      and another ^rule\r\n- next\r\n"],
    ["code in a list item", "- ```cpp ^rule\n  a >> 1;\n    b;\n  ```\n- next\n"],
  ])("gives back a %s so that it can be edited without losing a line", async (_name, note) => {
    await vault.write("Rules.md", note)
    const { text } = await call("read", { blockId: "rule" })
    await call("update_block", { blockId: "rule", text })
    expect(readFileSync(join(dir, "Rules.md"), "utf8")).toBe(note)
  })

  it("reads the items below a block, which can be its answer", async () => {
    await vault.write("Rules.md", "- Rules\n  - Stages >>> ^stages\n    - fetch ^st1\n\n    - decode\n  - other\n")
    expect(await call("read", { blockId: "^stages" })).toEqual({ path: "Rules.md", line: 1, marker: "-", text: "Stages >>>", children: "    - fetch ^st1\n\n    - decode" })
  })

  it("asks for the front and the back that it was given", async () => {
    const texts = [
      ["What does std::move do?", "It casts: `T&&`, see std::forward."],
      ["Is a >> 1 a logical shift?", "Only if a is unsigned; a << 1 always"],
      ["What does {{ name }} do in Vue?", "It prints {{name}}"],
      ["The price is $a", "or b$ in total"],
      ["When is P(X<x) = 0?", "never"],
      ["[ ] in Markdown", "a task"],
    ]
    const asRead = (s: string) => s.replace(/`/g, "")
    for (const type of ["basic", "reverse", "concept", "multiline"]) {
      const { cards } = await call("create_cards", { path: `Agent/${type}`, cards: texts.map(([front, back]) => ({ front, back, type })) })
      const forward = cards.filter((c: { key: string }) => c.key.endsWith(":f"))
      expect(cards).toHaveLength(texts.length * (type === "reverse" || type === "concept" ? 2 : 1))
      expect(forward.map((c: { front: string }) => asRead(c.front))).toEqual(texts.map(([front]) => asRead(front)))
      expect(forward.map((c: { back: string }) => asRead(c.back).replace(/^- /, ""))).toEqual(texts.map(([, back]) => asRead(back)))
    }
  })

  it("puts both sides in code if a backtick would hide the delimiter", async () => {
    const { cards } = await call("create_cards", { path: "Agent/Keys", cards: [{ front: "How is a ` typed?", back: "With the ` key" }] })
    expect(cards).toMatchObject([{ front: "`How is a ' typed?`", back: "`With the ' key`" }])
  })

  it("makes no cards of the heading and no ids of exponents", async () => {
    const card = { front: "Which grow faster?", back: "n ^2\nn ^3", type: "multiline" }
    const { cards } = await call("create_cards", { path: "Agent/Growth", heading: "std::vector\nand x ^2", cards: [card] })
    expect(cards).toMatchObject([{ front: card.front, back: "- n `^2`\n- n `^3`" }])
    expect(vault.cards().filter((c) => c.path === "Agent/Growth.md")).toHaveLength(1)
    expect(vault.locateBlock("2")).toBeUndefined()
  })

  it("writes nothing if one of the cards cannot be asked", async () => {
    const good = { front: "Capital of France", back: "Paris" }
    for (const bad of [{ front: "Capital of Italy" }, { front: "Capital of Italy", type: "cloze" }, { front: "Capital of Italy", back: " \n", type: "multiline" }]) {
      await expect(call("create_cards", { path: "Agent/None.md", cards: [good, bad] })).rejects.toThrow("Capital of Italy")
    }
    expect(existsSync(join(dir, "Agent/None.md"))).toBe(false)
    await call("create", { path: "Agent/Open", content: "```js\nnever closed\n" })
    for (const path of ["Agent/Open", "./Agent/Open.md", "./templates/Day"]) {
      await expect(call("create_cards", { path, cards: [good] })).rejects.toThrow("not closed")
    }
    expect(existsSync(join(dir, "templates/Day.md"))).toBe(false)
    expect(readFileSync(join(dir, "Agent/Open.md"), "utf8")).toBe("```js\nnever closed\n")
  })

  it("keeps the back of a cloze", async () => {
    await call("create_cards", { path: "Agent/Cloze", cards: [{ front: "The sun is a {{star}}.", back: "See std::sun", type: "cloze" }] })
    expect(readFileSync(join(dir, "Agent/Cloze.md"), "utf8")).toMatch(/^- The sun is a \{\{star\}\}\. \^g-\w{6}\n {2}- See `std::sun`\n$/)
  })

  it("counts all cards that are left in a quiz", async () => {
    await call("create", { path: "Bio/course", content: "---\nnew_per_day: 600\n---\n" })
    await call("create", { path: "Bio/Cards", content: Array.from({ length: 600 }, (_, n) => `- a${n} >> b\n`).join("") })
    expect((await call("quiz", { course: "Bio" })).remaining).toBe(600)
  })

  it("makes cards of long rows quickly", async () => {
    const cards = ["a", "{{ ", "a::b "].map((row) => ({ front: row.repeat(100_000 / row.length), back: "b" }))
    const start = performance.now()
    expect((await call("create_cards", { path: "Agent/Rows", cards })).cards).toHaveLength(3)
    expect(performance.now() - start).toBeLessThan(15_000)
  })
})
