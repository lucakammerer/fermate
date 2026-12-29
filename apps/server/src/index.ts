import { existsSync } from "node:fs"
import { type Vault, setting } from "@fermate/core/node"
import { handleHttp } from "@fermate/mcp"
import type { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { aiAvailable, generateCards } from "./ai"
import { vaultApi } from "./api"
import { guard } from "./brake"
import { FRESH, appFiles, listen, plainServer, withStart } from "./web"

export { AI_MODEL, aiAvailable, generateCards } from "./ai"
export { startDemo } from "./demo"

export interface ServerOptions {
  vault: Vault
  webDir?: string
}

const MB = 1_000_000
const atMost = (size: number) => bodyLimit({ maxSize: size, onError: (c) => c.json({ error: `Larger than ${size / MB} MB` }, 413) })
const uploads = atMost(100 * MB)
/** A note of a whole book has 5 MB. */
const others = atMost(20 * MB)

export function createApp({ vault, webDir }: ServerOptions): Hono {
  const server = plainServer()
  const password = setting("PASSWORD")
  const token = setting("TOKEN")
  server.use("*", guard(password, token))
  if (!password) {
    // Without a password the server only listens on loopback; checking Host blocks DNS rebinding from websites.
    server.use("*", (c, next) => (["localhost", "127.0.0.1", "[::1]"].includes(new URL(c.req.url).hostname) ? next() : Promise.resolve(c.text("Forbidden host", 403))))
  }

  server.use("*", (c, next) => (c.req.path === "/api/upload" ? uploads : others)(c, next))

  const api = vaultApi(vault)
  api.get("/api/ai", (c) => c.json({ available: aiAvailable() }))
  api.post("/api/ai/cards", async (c) => {
    if (!aiAvailable()) return c.json({ error: "Set ANTHROPIC_API_KEY to enable card generation" }, 400)
    const { path, text } = await c.req.json<{ path?: string; text?: string }>()
    return c.json(await generateCards(text ?? (path ? vault.read(path).content : "")))
  })
  api.all("/mcp", (c) => handleHttp(vault, c.req.raw))
  server.route("/", api)

  if (webDir && existsSync(webDir)) appFiles(server, webDir, "", async (c, html) => c.html(await withStart(html, c, "", (url) => api.request(url)), 200, { "Cache-Control": FRESH }))
  return server
}

export const startServer = ({ port, hostname, ...opts }: ServerOptions & { port: number; hostname?: string }) => listen(createApp(opts).fetch, port, hostname)
