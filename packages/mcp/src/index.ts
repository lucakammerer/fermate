import { type DueCard, type Grade4, parseBlocks, subtreeEnd } from "@fermate/core"
import type { Vault } from "@fermate/core/node"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { z } from "zod"
import { addCards } from "./cards"

export { CardError, type CardInput, addCards, cardMarkdown, literal } from "./cards"

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 1) }] })
const fail = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true })

const RATINGS: Record<string, Grade4> = { again: 1, hard: 2, good: 3, easy: 4 }

const brief = (c: DueCard, withBack = true) => ({
  key: c.key,
  front: c.front,
  ...(withBack ? { back: c.back } : {}),
  context: c.context,
  path: c.path,
  line: c.line,
  course: c.course ?? null,
  state: ["new", "learning", "review", "relearning"][c.state],
  due: c.due ?? null,
  reps: c.reps,
})

export function createMcpServer(vault: Vault): McpServer {
  const server = new McpServer({ name: "fermate", version: "0.1.0" }, { instructions: "This is a Markdown vault with spaced repetition. Notes are Markdown files; flashcards are list items like `- Question >> Answer`. Use search and read before editing, update_block for small edits, create_cards to add flashcards, quiz and grade_card to run a review session." })

  server.registerTool(
    "search",
    {
      description: "Full-text search over all notes. Returns matching blocks with path, line and block id.",
      inputSchema: { query: z.string().min(1), limit: z.number().int().min(1).max(100).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ query, limit }) => json(vault.search(query, limit ?? 20).map((h) => ({ ...h, snippet: h.snippet.replace(/\[\[\[|\]\]\]/g, "") }))),
  )

  server.registerTool(
    "read",
    {
      description: "Read a note by vault-relative path, or a single block by its id (without the ^). Also lists the cards in the note. The text of a block is what update_block takes: all of its lines without list marker and id. The items below it are in children.",
      inputSchema: { path: z.string().optional(), blockId: z.string().optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ path, blockId }) => {
      if (blockId) {
        const id = blockId.replace(/^\^/, "")
        const loc = vault.locateBlock(id)
        if (!loc) return fail(`Block ^${id} not found`)
        const { content } = vault.read(loc.path)
        const blocks = parseBlocks(content)
        const at = blocks.findIndex((b) => b.id === id)
        if (at < 0) return fail(`Block ^${id} not found`)
        const { line, marker, text, end } = blocks[at]
        const children = content.slice(end, subtreeEnd(blocks, at)).trimEnd()
        return json({ path: loc.path, line, marker: marker.trim(), text, ...(children ? { children } : {}) })
      }
      if (!path) return fail("Pass a path or a blockId")
      const resolved = vault.resolve(path) ?? path
      const { content, hash } = vault.read(resolved)
      const cards = vault.cards().filter((c) => c.path === resolved).map((c) => brief(vault.toDue(c)))
      return json({ path: resolved, hash, content, cards })
    },
  )

  server.registerTool(
    "create",
    {
      description: "Create a new Markdown note. Fails if the file exists. Paths are vault-relative; .md is added when missing.",
      inputSchema: { path: z.string().min(1), content: z.string() },
    },
    async ({ path, content }) => json(await vault.create(path, content)),
  )

  server.registerTool(
    "update_block",
    {
      description: "Replace the text of one block (list item, paragraph or heading) by its block id. The new text takes the place of all of its lines, so read the block first. Indentation, list marker, children and the id are kept.",
      inputSchema: { blockId: z.string().min(1), text: z.string() },
    },
    async ({ blockId, text }) => json(await vault.updateBlock(blockId.replace(/^\^/, ""), text)),
  )

  server.registerTool(
    "create_cards",
    {
      description:
        "Append flashcards to a note (created if missing). Types: basic (front >> back), reverse (both directions), concept (term :: definition), descriptor, cloze (put {{answers}} in front; a back becomes a note below it) and multiline (back lines become an answer list). Delimiters and braces in the text of other types are written as code. If one card cannot be made, nothing is written.",
      inputSchema: {
        path: z.string().min(1),
        cards: z
          .array(
            z.object({
              front: z.string().min(1),
              back: z.string().optional(),
              type: z.enum(["basic", "reverse", "concept", "descriptor", "cloze", "multiline"]).optional(),
            }),
          )
          .min(1)
          .max(200),
        heading: z.string().optional(),
      },
    },
    async ({ path, cards, heading }) => {
      const added = await addCards(vault, path, cards, heading)
      return json({ path: added.path, cards: added.cards.map((c) => ({ key: c.key, front: c.front, back: c.back })) })
    },
  )

  server.registerTool(
    "get_due_cards",
    {
      description: "List cards due now (reviews first, then new cards paced by exam dates). Includes answers.",
      inputSchema: { course: z.string().optional(), limit: z.number().int().min(1).max(500).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ course, limit }) => json(vault.due({ course, limit: limit ?? 50 }).map((c) => brief(c))),
  )

  server.registerTool(
    "quiz",
    {
      description: "Get the next due card without its answer, to ask the user. Call grade_card with the key after they answer. Pass reveal: true to also get the answer for checking.",
      inputSchema: { course: z.string().optional(), reveal: z.boolean().optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ course, reveal }) => {
      const [card] = vault.due({ course, limit: 1 })
      if (!card) return json({ done: true, message: "Nothing due right now." })
      return json({ remaining: vault.queue({ course }).length, card: brief(card, !!reveal) })
    },
  )

  server.registerTool(
    "grade_card",
    {
      description: "Record a review for a card key: again (forgot), hard, good or easy (or 1-4). Returns the next due date. With the reps that the card had when it was shown, a call that is sent again does not count twice.",
      inputSchema: { key: z.string().min(1), rating: z.union([z.enum(["again", "hard", "good", "easy"]), z.number().int().min(1).max(4)]), reps: z.number().int().min(0).max(100_000).optional() },
    },
    async ({ key, rating, reps }) => {
      const r = typeof rating === "number" ? (rating as Grade4) : RATINGS[rating]
      const card = await vault.grade(key, r, { src: "mcp", reps })
      return json({ key: card.key, due: card.due, state: brief(card).state })
    },
  )

  server.registerTool(
    "get_study_plan",
    {
      description: "Per course exam dates, remaining new cards and a day by day plan of reviews and new cards until the exams.",
      annotations: { readOnlyHint: true },
    },
    async () => json(vault.plan()),
  )

  server.registerTool(
    "stats",
    {
      description: "Review statistics: due, new, retention, streak, exam readiness per course, 14 day forecast and last 30 days of activity.",
      inputSchema: { course: z.string().optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ course }) => {
      const s = vault.stats(course)
      return json({ ...s, heatmap: s.heatmap.slice(-30), forecast: s.forecast.slice(0, 14) })
    },
  )

  return server
}

export async function serveStdio(vault: Vault): Promise<void> {
  const server = createMcpServer(vault)
  await server.connect(new StdioServerTransport())
}

export async function handleHttp(vault: Vault, req: Request): Promise<Response> {
  const server = createMcpServer(vault)
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  await server.connect(transport)
  return transport.handleRequest(req)
}
