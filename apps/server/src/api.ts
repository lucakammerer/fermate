import { statSync } from "node:fs"
import { extname } from "node:path"
import { EncodingError, type Grade4, type VaultEvent, newBlockId } from "@fermate/core"
import { ConflictError, GradedError, NotFoundError, type SaveId, type Vault, dailyNote, linkMention, preview, saveAttachment, tagged, unlinked } from "@fermate/core/node"
import { CardError, type CardInput, addCards, cardMarkdown, literal } from "@fermate/mcp"
import { type Context, Hono } from "hono"
import { HTTPException } from "hono/http-exception"
import { streamSSE } from "hono/streaming"
import { FRESH, MIME, contentOf } from "./web"

const MAX_WAITING = 200
/** Pages that are open at once. Each one gets every event, and one that is refused asks again later. */
const MAX_PAGES = 200
/** Nobody keeps an answer for so long. Then a clock was set in between. */
const TOO_LATE = 365 * 86_400_000
const isGrade = (r: unknown): r is Grade4 => r === 1 || r === 2 || r === 3 || r === 4

/** Events for as long as the page is open. `follow` gets a function that sends one and returns another one that ends that. */
export function events(c: Context, follow: (send: (e: object) => void) => () => void): Response {
  // Nobody would ever end the stream.
  if (c.req.method === "HEAD") return c.body(null)
  return streamSSE(c, async (stream) => {
    let waiting = 0
    const write = (message: { data: string; event?: string }) => {
      // Who does not read them comes back and asks for everything.
      if (++waiting > MAX_WAITING) stream.abort()
      else void stream.writeSSE(message).finally(() => waiting--)
    }
    const unfollow = follow((e) => write({ data: JSON.stringify(e) }))
    const ping = setInterval(() => write({ event: "ping", data: "" }), 25_000)
    await new Promise<void>((resolve) => stream.onAbort(resolve))
    clearInterval(ping)
    unfollow()
  })
}

/** Everything that the web app does with a vault. `report` gets the errors that nobody expected. */
export function vaultApi(vault: Vault, report: (e: Error) => void = console.error): Hono {
  const app = new Hono()

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse()
    if (err instanceof ConflictError) return c.json({ error: "conflict", path: err.path, current: err.current, hash: err.hash, arrived: err.arrived }, 409)
    if (err instanceof GradedError) return c.json({ error: "graded" }, 409)
    if (err instanceof NotFoundError) return c.json({ error: err.message }, 404)
    if (err instanceof EncodingError) return c.json({ error: err.message }, 422)
    if (err instanceof CardError || err instanceof SyntaxError || err.message.startsWith("Invalid path")) return c.json({ error: err.message }, 400)
    report(err)
    return c.json({ error: err.message }, 500)
  })

  const q = (c: Context, k: string) => c.req.query(k) ?? ""
  const path = (c: Context) => {
    const p = q(c, "path")
    if (!p) throw new Error("Invalid path: missing")
    return p
  }

  app.get("/api/files", (c) => c.json(vault.files()))
  app.get("/api/file", (c) => c.json(vault.read(path(c))))
  app.put("/api/file", async (c) => {
    const body = await c.req.json<{ path: string; content: string; baseHash?: string | null; save?: SaveId }>()
    return c.json(await vault.write(body.path, body.content, body.baseHash, body.save))
  })
  app.post("/api/file", async (c) => {
    const body = await c.req.json<{ path: string; content?: string }>()
    return c.json(await vault.create(body.path, body.content ?? ""))
  })
  // Vault files are user content: sandboxed so an SVG or HTML file cannot run script against the API, and a script is only a file.
  const typeOf = (p: string) => (/\.m?js$/i.test(p) ? undefined : MIME[extname(p).toLowerCase()]) ?? "application/octet-stream"
  const raw = (c: Context, p: string) => {
    const file = vault.abs(p)
    const stat = statSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile()) throw new NotFoundError(`Not found: ${p}`)
    return c.body(contentOf(file), 200, {
      "Content-Type": typeOf(p),
      "Content-Length": String(stat.size),
      "Content-Security-Policy": "sandbox",
      "Cache-Control": FRESH,
    })
  }
  app.get("/api/raw", (c) => raw(c, path(c)))
  app.get("/api/embed", (c) => {
    const p = vault.resolve(q(c, "target"))
    return p ? raw(c, p) : c.json({ error: "not found" }, 404)
  })
  app.get("/api/search", (c) => c.json(vault.search(q(c, "q"), Number(q(c, "limit")) || 30)))
  app.get("/api/backlinks", (c) => c.json(vault.backlinks(path(c))))
  app.get("/api/resolve", (c) => c.json(vault.lead(q(c, "target"), q(c, "from") || undefined, q(c, "markdown") === "true") ?? { path: null, anchor: "" }))
  app.get("/api/tags", (c) => c.json(vault.tags()))
  app.get("/api/cards", (c) => {
    const p = q(c, "path")
    return c.json(vault.cards().filter((x) => !p || x.path === p).map((x) => vault.toDue(x)))
  })
  app.get("/api/due", (c) => c.json(vault.due({ course: c.req.query("course"), path: c.req.query("path"), limit: Number(q(c, "limit")) || undefined })))
  app.delete("/api/file", async (c) => c.json(await vault.trash(path(c))))
  app.post("/api/append", async (c) => {
    const { path: p, markdown } = await c.req.json<{ path: string; markdown: string }>()
    return c.json(await vault.append(p, markdown))
  })
  app.post("/api/rename", async (c) => {
    const { from, to } = await c.req.json<{ from: string; to: string }>()
    return c.json(await vault.rename(from, to))
  })
  app.post("/api/rename-folder", async (c) => {
    const { from, to } = await c.req.json<{ from: string; to: string }>()
    return c.json(await vault.renameFolder(from, to))
  })
  app.get("/api/aliases", (c) => c.json(Object.fromEntries(vault.aliases())))
  app.post("/api/blockref", async (c) => {
    const { path: p, line } = await c.req.json<{ path: string; line: number }>()
    return c.json({ id: await vault.ensureBlockAt(p, line) })
  })
  app.get("/api/preview", (c) => c.json(preview(vault, q(c, "target"), c.req.query("from"))))
  app.get("/api/tag", (c) => c.json(tagged(vault, q(c, "tag"))))
  app.get("/api/unlinked", (c) => c.json(unlinked(vault, path(c))))
  app.post("/api/link-mention", async (c) => {
    const { path: p, line, target } = await c.req.json<{ path: string; line: number; target: string }>()
    await linkMention(vault, p, line, target)
    return c.json({ ok: true })
  })
  app.post("/api/daily", async (c) => {
    const { date } = await c.req.json<{ date?: string }>().catch(() => ({ date: undefined }))
    const [y, m, d] = (date ?? "").split("-").map(Number)
    return c.json({ path: await dailyNote(vault, date ? new Date(y, m - 1, d) : undefined) })
  })
  app.get("/api/templates", (c) => c.json(vault.files().filter((f) => f.kind === "note" && /^templates\//i.test(f.path)).map((f) => ({ path: f.path, title: f.path.split("/").pop()!.replace(/\.md$/i, "") }))))
  app.post("/api/upload", async (c) => {
    const name = q(c, "name") || "file"
    return c.json({ path: await saveAttachment(vault, name, new Uint8Array(await c.req.arrayBuffer())) })
  })
  app.post("/api/grade", async (c) => {
    const { key, rating, ms, id, reps, ago } = await c.req.json<{ key: string; rating: number; ms?: number; id?: string; reps?: number; ago?: number }>()
    if (!isGrade(rating)) return c.json({ error: "rating must be 1-4" }, 400)
    if (id !== undefined && typeof id !== "string") return c.json({ error: "id must be a string" }, 400)
    if (typeof (ago ?? 0) !== "number") return c.json({ error: "ago must be a number" }, 400)
    const late = ago && ago > 0 && ago < TOO_LATE ? Math.trunc(ago) : 0
    return c.json(await vault.grade(key, rating, { ms, src: "web", id, reps, now: new Date(vault.now().getTime() - late) }))
  })
  app.post("/api/undo", async (c) => {
    const { id } = await c.req.json<{ id?: string }>().catch(() => ({ id: undefined }))
    const r = await vault.undo(id)
    const card = r && vault.cardByKey(r.key)
    return c.json({ card: card ? vault.toDue(card) : null })
  })
  app.get("/api/stats", (c) => {
    const course = c.req.query("course")
    const queue = vault.queue({ course })
    const stats = vault.stats(course)
    const courses = stats.courses.map((x) => ({ ...x, queue: queue.filter((card) => card.course === x.id).length }))
    return c.json({ ...stats, courses, queue: queue.length, newToday: queue.filter((x) => !vault.state(x.key)).length })
  })
  app.get("/api/courses", (c) => c.json(vault.courses))
  app.patch("/api/courses", async (c) => {
    const { path: p, ...patch } = await c.req.json<{ path: string; exam?: string | null; exam_mode?: boolean; retention?: number }>()
    return c.json(await vault.updateFrontmatter(p, patch))
  })
  app.get("/api/plan", (c) => c.json(vault.plan()))
  app.post("/api/highlight", async (c) => {
    const { pdf, page, text, note, card } = await c.req.json<{ pdf: string; page: number; text: string; note?: string; card?: { front: string; back: string } }>()
    const target = note ?? pdf.replace(/\.pdf$/i, " highlights.md")
    const name = pdf.split("/").pop()!
    const one = (s: string) => s.replace(/\s+/g, " ").trim()
    const blockId = newBlockId()
    const link = `[[${name}#page=${page}]]`
    const block = card ? `${cardMarkdown({ type: "basic", front: one(card.front), back: one(card.back) }, blockId)}\n  - ${link}` : `- ${literal(one(text))} ${link} ^${blockId}`
    const head = `---\nsource: "[[${name}]]"\n---\n# ${name.replace(/\.pdf$/i, "")}\n\n`
    await vault.append(target, block, head)
    return c.json({ path: target, blockId })
  })
  app.get("/api/events", (c) => {
    if (vault.listenerCount("event") >= MAX_PAGES) return c.json({ error: "Too many open pages" }, 503)
    return events(c, (send) => {
      vault.on("event", send as (e: VaultEvent) => void)
      return () => vault.off("event", send)
    })
  })
  app.post("/api/cards", async (c) => {
    const { path: p, cards } = await c.req.json<{ path: string; cards: CardInput[] }>()
    await addCards(vault, p, cards)
    return c.json({ ok: true })
  })
  return app
}
