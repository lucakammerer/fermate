import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { type FileHandle, open } from "node:fs/promises"
import type { Server } from "node:http"
import { extname, join, normalize } from "node:path"
import { serve } from "@hono/node-server"
import { startUrls } from "@fermate/core"
import { type Context, Hono } from "hono"
import { compress } from "hono/compress"
import { secureHeaders } from "hono/secure-headers"
import { tryDecode } from "hono/utils/url"

export const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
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
  ".xml": "application/xml",
}

/** For files with a hash in their name. */
const IMMUTABLE = "public, max-age=31536000, immutable"
/** For everything else. Without `private`, Cloudflare lets browsers keep a file for hours, and after an update they mix old scripts with a new page. */
export const FRESH = "private, no-cache"

/** Browsers say which website a request comes from, other programs like curl do not. */
function isFromOtherWebsite(c: Context): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) return false
  const site = c.req.header("sec-fetch-site")
  if (site) return site !== "same-origin" && site !== "none"
  const origin = c.req.header("origin")
  // A proxy may have the certificate, so the scheme can differ.
  return !!origin && origin.replace(/^https?:\/\//, "") !== c.req.header("host")
}

/** What every server has. */
export function plainServer(): Hono {
  const server = new Hono()
  server.use("*", secureHeaders())
  server.use("*", (c, next) => (isFromOtherWebsite(c) ? Promise.resolve(c.text("Forbidden origin", 403)) : next()))
  server.get("/api/health", (c) => c.json({ ok: true }))
  return server
}

/** One address for each file, and there is no way to any other file. `a.html` is at `/a`. */
export function website(app: Hono, dir: string) {
  app.use("/assets/*", compress())
  for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    const file = join(dir, name)
    if (statSync(file).isDirectory()) continue
    const url = `/${name.replaceAll("\\", "/").replace(/^index\.html$|\.html$/, "")}`
    const content = new Uint8Array(readFileSync(file))
    app.get(url, (c) =>
      c.body(content, 200, {
        "Content-Type": MIME[extname(name)] ?? "application/octet-stream",
        "Content-Security-Policy": "default-src 'self'",
        "Cache-Control": url.startsWith("/assets/") ? IMMUTABLE : FRESH,
      }),
    )
  }
}

/** In pieces, as a slow reader would otherwise keep all of the file in the memory. */
export function contentOf(file: string): ReadableStream<Uint8Array> {
  let handle: FileHandle | undefined
  return new ReadableStream(
    {
      async pull(controller) {
        handle ??= await open(file)
        const { buffer, bytesRead } = await handle.read({ buffer: Buffer.alloc(65_536) })
        if (bytesRead) return controller.enqueue(buffer.subarray(0, bytesRead))
        await handle.close()
        controller.close()
      },
      cancel: () => handle?.close(),
    },
    // Nothing is opened for an answer that nobody reads, as for HEAD.
    { highWaterMark: 0 },
  )
}

/**
 * Only the scripts of the app run in its page, and none that a note brings with it. pdf.js reads some pictures with WebAssembly.
 * Vault files are at the same origin, so none of them may have the type of a script.
 */
function onlyOwnScripts(html: string): string {
  const inline = [...html.matchAll(/<script>([^]*?)<\/script>/g)].map(([, code]) => ` 'sha256-${createHash("sha256").update(code).digest("base64")}'`)
  return `script-src 'self' 'wasm-unsafe-eval'${inline.join("")}; object-src 'none'; base-uri 'none'; form-action 'none'`
}

type Answer = Response | Promise<Response>

/** The files of the app below `base`. Every other address is a page of it, which `page` finishes. */
export function appFiles(app: Hono, webDir: string, base: string, page: (c: Context, html: string) => Answer) {
  const index = join(webDir, "index.html")
  app.use(`${base}/assets/*`, compress())
  app.get(`${base}/*`, (c) => {
    const { pathname } = new URL(c.req.url)
    const rel = normalize(tryDecode(pathname.slice(base.length), decodeURIComponent)).replace(/^(\.\.[/\\])+/, "")
    const file = join(webDir, rel)
    if (file === index || !file.startsWith(webDir) || !existsSync(file) || !statSync(file).isFile()) {
      // The addresses in the page start at `/`, those in the other files at their own place.
      const html = readFileSync(index, "utf8").replaceAll('="/', `="${base}/`)
      c.header("Content-Security-Policy", onlyOwnScripts(html))
      return page(c, html)
    }
    return c.body(contentOf(file), 200, {
      "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
      "Content-Length": String(statSync(file).size),
      "Cache-Control": file.startsWith(join(webDir, "assets")) ? IMMUTABLE : FRESH,
    })
  })
}

/** Puts the first answers that the app needs into its page, so that it is complete at once. */
export async function withStart(html: string, c: Context, base: string, ask: (url: string) => Answer): Promise<string> {
  const { pathname, search } = new URL(c.req.url)
  const start: string[] = []
  for (const url of startUrls(pathname.slice(base.length), search)) {
    const answer = await ask(url)
    if (answer.ok) start.push(`${JSON.stringify(url)}:${await answer.text()}`)
  }
  const block = `<script type="application/json" id="start">{${start.join().replaceAll("<", "\\u003c")}}</script>`
  return html.replace("</body>", () => `${block}</body>`)
}

export function listen(fetch: Hono["fetch"], port: number, hostname = "127.0.0.1"): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch, port, hostname }, () => resolve(server as Server)).once("error", reject)
  })
}
