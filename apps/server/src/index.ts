import { existsSync } from "node:fs"
import { APP_NAME } from "@fermate/core"
import { type Vault, setting } from "@fermate/core/node"
import { handleHttp } from "@fermate/mcp"
import type { Hono } from "hono"
import { basicAuth } from "hono/basic-auth"
import { bearerAuth } from "hono/bearer-auth"
import { timingSafeEqual } from "hono/utils/buffer"
import { aiAvailable, generateCards } from "./ai"
import { vaultApi } from "./api"
import { brake } from "./brake"
import { FRESH, appFiles, listen, plainServer, withStart } from "./web"

export { AI_MODEL, aiAvailable, generateCards } from "./ai"
export { startDemo } from "./demo"

export interface ServerOptions {
  vault: Vault
  webDir?: string
}

export function createApp({ vault, webDir }: ServerOptions): Hono {
  const server = plainServer()
  const password = setting("PASSWORD")
  const token = setting("TOKEN")
  if (password || token) server.use("*", brake())
  if (token) server.use("/mcp", bearerAuth({ token }))
  if (password) {
    const auth = basicAuth({ realm: APP_NAME, verifyUser: (_name, given) => timingSafeEqual(given, password) })
    server.use("*", (c, next) => (c.req.path === "/mcp" && token ? next() : auth(c, next)))
  } else {
    // Without a password the server only listens on loopback; checking Host blocks DNS rebinding from websites.
    server.use("*", (c, next) => (["localhost", "127.0.0.1", "[::1]"].includes(new URL(c.req.url).hostname) ? next() : Promise.resolve(c.text("Forbidden host", 403))))
  }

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
