import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import type { Server } from "node:http"
import { extname, join, normalize } from "node:path"
import { serve } from "@hono/node-server"
import { APP_NAME, EncodingError, type Grade4, type VaultEvent, newBlockId } from "@fermate/core"
import { ConflictError, GradedError, NotFoundError, type Vault, dailyNote, linkMention, preview, saveAttachment, setting, tagged, unlinked } from "@fermate/core/node"
import { CardError, type CardInput, addCards, cardMarkdown, handleHttp, literal } from "@fermate/mcp"
import { aiAvailable, generateCards } from "./ai"
import { brake } from "./brake"

export { AI_MODEL, aiAvailable, generateCards } from "./ai"
import { type Context, Hono } from "hono"
import { basicAuth } from "hono/basic-auth"
import { bearerAuth } from "hono/bearer-auth"
import { HTTPException } from "hono/http-exception"
import { secureHeaders } from "hono/secure-headers"
import { streamSSE } from "hono/streaming"
import { timingSafeEqual } from "hono/utils/buffer"
import { tryDecode } from "hono/utils/url"

export interface ServerOptions {
  vault: Vault
  webDir?: string
  /** Shows the website in the folder `site` of `webDir` on `/`, and the app with its API on `/app/`. */
  site?: boolean
  extend?: (app: Hono) => void
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".pdf": "application/pdf",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
}

const IMMUTABLE = "public, max-age=31536000, immutable"

/** One address for each file, open to everyone. There is no way to any other file. */
function website(app: Hono, dir: string) {
  for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    const file = join(dir, name)
    if (statSync(file).isDirectory()) continue
    const url = `/${name.replaceAll("\\", "/").replace(/^index\.html$/, "")}`
    const content = new Uint8Array(readFileSync(file))
    app.get(url, (c) =>
      c.body(content, 200, {
        "Content-Type": MIME[extname(name)] ?? "application/octet-stream",
        "Content-Security-Policy": "default-src 'self'",
        "Cache-Control": url.startsWith("/assets/") ? IMMUTABLE : "no-cache",
      }),
    )
  }
}

const isGrade = (r: unknown): r is Grade4 => r === 1 || r === 2 || r === 3 || r === 4

/** Browsers say which website a request comes from, other programs like curl do not. */
function isFromOtherWebsite(c: Context): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) return false
  const site = c.req.header("sec-fetch-site")
  if (site) return site !== "same-origin" && site !== "none"
  const origin = c.req.header("origin")
  // A proxy may have the certificate, so the scheme can differ.
  return !!origin && origin.replace(/^https?:\/\//, "") !== c.req.header("host")
}

export function createApp({ vault, webDir, site, extend }: ServerOptions): Hono {
  const server = new Hono()
  server.use("*", secureHeaders())
  server.use("*", (c, next) => (isFromOtherWebsite(c) ? Promise.resolve(c.text("Forbidden origin", 403)) : next()))
  server.get("/api/health", (c) => c.json({ ok: true }))
  if (site) website(server, join(webDir ?? "", "site"))

  const base = site ? "/app" : ""
  const app = server.basePath(base || "/")
  const password = setting("PASSWORD")
  const token = setting("TOKEN")
  if (password || token) app.use("*", brake())
  if (token) app.use("/mcp", bearerAuth({ token }))
  if (password) {
    const auth = basicAuth({ realm: APP_NAME, verifyUser: (_name, given) => timingSafeEqual(given, password) })
    app.use("*", (c, next) => (c.req.path === `${base}/mcp` && token ? next() : auth(c, next)))
  } else {
    // Without a password the server only listens on loopback; checking Host blocks DNS rebinding from websites.
    app.use("*", (c, next) => (["localhost", "127.0.0.1", "[::1]"].includes(new URL(c.req.url).hostname) ? next() : Promise.resolve(c.text("Forbidden host", 403))))
  }

  server.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse()
    if (err instanceof ConflictError) return c.json({ error: "conflict", path: err.path, current: err.current, hash: err.hash }, 409)
    if (err instanceof GradedError) return c.json({ error: "graded" }, 409)
    if (err instanceof NotFoundError) return c.json({ error: err.message }, 404)
    if (err instanceof EncodingError) return c.json({ error: err.message }, 422)
    if (err instanceof CardError || err.message.startsWith("Invalid path")) return c.json({ error: err.message }, 400)
    console.error(err)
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
    const body = await c.req.json<{ path: string; content: string; baseHash?: string | null }>()
    return c.json(await vault.write(body.path, body.content, body.baseHash))
  })
  app.post("/api/file", async (c) => {
    const body = await c.req.json<{ path: string; content?: string }>()
    return c.json(await vault.create(body.path, body.content ?? ""))
  })
  // Vault files are user content: sandboxed so an SVG or HTML file cannot run script against the API.
  const raw = (c: Context, p: string) =>
    c.body(new Uint8Array(vault.readRaw(p)), 200, { "Content-Type": MIME[extname(p).toLowerCase()] ?? "application/octet-stream", "Content-Security-Policy": "sandbox", "Cache-Control": "no-cache" })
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
    const { key, rating, ms, id, reps } = await c.req.json<{ key: string; rating: number; ms?: number; id?: string; reps?: number }>()
    if (!isGrade(rating)) return c.json({ error: "rating must be 1-4" }, 400)
    if (id !== undefined && typeof id !== "string") return c.json({ error: "id must be a string" }, 400)
    return c.json(await vault.grade(key, rating, { ms, src: "web", id, reps }))
  })
  app.post("/api/undo", async (c) => {
    const { id } = await c.req.json<{ id?: string }>().catch(() => ({ id: undefined }))
    const r = vault.undo(id)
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
    const exists = vault.files().some((f) => f.path === target)
    const head = exists ? "" : `---\nsource: "[[${name}]]"\n---\n# ${name.replace(/\.pdf$/i, "")}\n\n`
    await vault.append(target, head + block)
    return c.json({ path: target, blockId })
  })
  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const send = (e: VaultEvent) => void stream.writeSSE({ data: JSON.stringify(e) })
      vault.on("event", send)
      const ping = setInterval(() => void stream.writeSSE({ event: "ping", data: "" }), 25_000)
      await new Promise<void>((resolve) => stream.onAbort(resolve))
      clearInterval(ping)
      vault.off("event", send)
    }),
  )

  app.get("/api/ai", (c) => c.json({ available: aiAvailable() }))
  app.post("/api/ai/cards", async (c) => {
    if (!aiAvailable()) return c.json({ error: "Set ANTHROPIC_API_KEY to enable card generation" }, 400)
    const { path: p, text } = await c.req.json<{ path?: string; text?: string }>()
    const source = text ?? (p ? vault.read(p).content : "")
    return c.json(await generateCards(source))
  })
  app.post("/api/cards", async (c) => {
    const { path: p, cards } = await c.req.json<{ path: string; cards: CardInput[] }>()
    await addCards(vault, p, cards)
    return c.json({ ok: true })
  })

  app.all("/mcp", (c) => handleHttp(vault, c.req.raw))

  extend?.(app)

  if (webDir && existsSync(webDir)) {
    const index = join(webDir, "index.html")
    app.get("*", (c) => {
      const { pathname } = new URL(c.req.url)
      if (site && pathname === base) return c.redirect(`${base}/`, 307)
      const rel = normalize(tryDecode(pathname.slice(base.length), decodeURIComponent)).replace(/^(\.\.[/\\])+/, "")
      let file = join(webDir, rel)
      if (!file.startsWith(webDir) || !existsSync(file) || !statSync(file).isFile()) file = index
      // The addresses in the page start at `/`, those in the other files at their own place.
      const content = file === index ? readFileSync(file, "utf8").replaceAll('="/', `="${base}/`) : new Uint8Array(readFileSync(file))
      return c.body(content, 200, {
        "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
        "Cache-Control": file.startsWith(join(webDir, "assets")) ? IMMUTABLE : "no-cache",
      })
    })
  }
  return server
}

export function startServer(opts: ServerOptions & { port: number; hostname?: string }): Promise<Server> {
  const app = createApp(opts)
  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, port: opts.port, hostname: opts.hostname ?? "127.0.0.1" }, () => resolve(server as Server))
  })
}
