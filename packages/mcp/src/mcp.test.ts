import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Vault } from "@gyrus/core/node"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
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
  dir = mkdtempSync(join(tmpdir(), "gyrus-mcp-"))
  cpSync(join(import.meta.dirname, "../../../demo-vault"), dir, { recursive: true, filter: (s) => !s.includes(".gyrus") })
  vault = await Vault.open(dir)
  const [a, b] = InMemoryTransport.createLinkedPair()
  await createMcpServer(vault).connect(a)
  client = new Client({ name: "test", version: "1" })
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
    const g = await call("grade_card", { key: q.card.key, rating: "easy" })
    expect(g.state).not.toBe("new")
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

  it("counts all cards that are left in a quiz", async () => {
    await call("create", { path: "Bio/course", content: "---\nnew_per_day: 600\n---\n" })
    await call("create", { path: "Bio/Cards", content: Array.from({ length: 600 }, (_, n) => `- a${n} >> b\n`).join("") })
    expect((await call("quiz", { course: "Bio" })).remaining).toBe(600)
  })
})
