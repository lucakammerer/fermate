import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Vault } from "@fermate/core/node"
import type { Hono } from "hono"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createApp } from "./index"

const login = { authorization: `Basic ${btoa("fermate:pw")}` }
const PAGE = '<html data-base="/"><link href="/icon.svg"><script src="/assets/app-1.js"></script>'
let root: string
let vault: Vault
let app: Hono

/** As a proxy asks: http inside, with the name of the website and the address of the visitor. */
const ask = (path: string, init: RequestInit = {}, from = "203.0.113.7") =>
  app.request(`http://fermate.example${path}`, { ...init, headers: { "x-forwarded-for": from, "x-forwarded-proto": "https", ...(init.headers as Record<string, string>) } })

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "fermate-site-"))
  const files = {
    "vault/Secret.md": "secret words >> hidden\n",
    "vault/a.svg": "<svg/>",
    "web/index.html": PAGE,
    "web/assets/app-1.js": "app()",
    "web/sw.js": "work()",
    "web/site/index.html": "website",
    "web/site/robots.txt": "robots",
    "web/site/assets/site-1.css": "p{}",
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  vault = await Vault.open(join(root, "vault"))
  vi.stubEnv("FERMATE_PASSWORD", "pw")
  app = createApp({ vault, webDir: join(root, "web"), site: true })
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
  await vault.close()
  rmSync(root, { recursive: true, force: true })
})

it("shows nothing but the website and its health without the password", async () => {
  const open = { "/": "website", "/robots.txt": "robots", "/assets/site-1.css": "p{}", "/api/health": '{"ok":true}' }
  for (const [path, text] of Object.entries(open)) {
    const res = await ask(path)
    expect([path, res.status, await res.text()]).toEqual([path, 200, text])
  }
  const page = await ask("/")
  expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8")
  expect(page.headers.get("content-security-policy")).toBe("default-src 'self'")

  const routes = [...new Set(app.routes.map((r) => r.path.replaceAll("*", "Secret.md")))].filter((path) => !(path in open))
  expect(routes).toContain("/app/api/upload")
  const paths = [
    ...routes,
    ...routes.map((path) => path.replace(/^\/app/, "")),
    ...["/app", "/app/", "/app/note/Secret.md", "/app/assets/app-1.js", "/app/api/health", "/app/site/index.html", "/api/none", "/index.html", "/sw.js", "/assets/app-1.js", "/site/index.html", "/Secret.md"],
    ...["//app/api/files", "/app//api/files", "/App/api/files", "/%61pp/api/files", "/x/../app/api/files", "/api/health/../files", "/app/api/files/", "/assets/..%2f..%2findex.html", "/..%2f..%2fvault/Secret.md"],
  ]
  for (const path of paths) {
    if (path in open || path === "") continue
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      const body = method === "GET" ? undefined : JSON.stringify({ path: "Secret.md", content: "lost", markdown: "lost" })
      const res = await ask(`${path}?path=Secret.md&target=Secret&q=secret`, { method, body })
      expect([401, 404], `${method} ${path}`).toContain(res.status)
      expect(await res.text(), `${method} ${path}`).toMatch(/^(Unauthorized|404 Not Found)$/)
    }
  }
  expect(vault.read("Secret.md").content).toBe("secret words >> hidden\n")
})

it("serves the app below /app/ after the login", async () => {
  const res = await ask("/app", { headers: login })
  expect([res.status, res.headers.get("location")]).toEqual([307, "/app/"])
  for (const path of ["/app/", "/app/index.html", "/app/note/Deep/Link.md", "/app/note/50%.md"]) {
    const page = await ask(path, { headers: login })
    expect(await page.text()).toBe('<html data-base="/app/"><link href="/app/icon.svg"><script src="/app/assets/app-1.js"></script>')
    expect(page.headers.get("cache-control")).toBe("no-cache")
  }
  const get = async (path: string) => (await ask(path, { headers: login })).text()
  expect(await get("/app/sw.js")).toBe("work()")
  expect(await get("/app/api/raw?path=a.svg")).toBe("<svg/>")
  expect(await get("/app/api/embed?target=a.svg")).toBe("<svg/>")
  expect(JSON.parse(await get("/app/api/cards"))).toHaveLength(1)
  expect((await ask("/app/assets/app-1.js", { headers: login })).headers.get("cache-control")).toContain("immutable")
  await ask("/app/api/upload?name=b.txt", { method: "POST", headers: login, body: "b" })
  expect(existsSync(join(root, "vault/Attachments/b.txt"))).toBe(true)
  expect((await ask("/api/files", { headers: login })).status).toBe(404)
})

it("refuses writes that another website sends, also behind a proxy", async () => {
  const daily = async (from: Record<string, string>) => (await ask("/app/api/daily", { method: "POST", headers: { host: "fermate.example", ...login, ...from } })).status
  const theirs: Record<string, string>[] = [{ origin: "https://attacker.example", "sec-fetch-site": "cross-site" }, { origin: "https://attacker.example" }, { origin: "null" }]
  for (const from of theirs) expect(await daily(from), JSON.stringify(from)).toBe(403)
  expect(existsSync(join(root, "vault/Daily"))).toBe(false)
  // https outside, http inside.
  const own: Record<string, string>[] = [{ origin: "https://fermate.example", "sec-fetch-site": "same-origin" }, { origin: "https://fermate.example" }]
  for (const from of own) expect(await daily(from), JSON.stringify(from)).toBe(200)
})

it("takes the token for /app/mcp and only there", async () => {
  vi.stubEnv("FERMATE_TOKEN", "tok")
  app = createApp({ vault, webDir: join(root, "web"), site: true })
  const post = async (path: string, authorization: string) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
    return (await ask(path, { method: "POST", headers: { authorization, accept: "application/json, text/event-stream", "content-type": "application/json" }, body })).status
  }
  expect(await post("/app/mcp", "Bearer tok")).toBe(200)
  expect(await post("/app/mcp", login.authorization)).not.toBe(200)
  expect(await post("/app/mcp/", "Bearer tok")).toBe(401)
  expect(await post("/mcp", "Bearer tok")).toBe(404)
})

it("stays on / without the website", async () => {
  app = createApp({ vault, webDir: join(root, "web") })
  const page = async (path: string) => (await ask(path, { headers: login })).text()
  expect([await page("/"), await page("/app/note/a.md")]).toEqual([PAGE, PAGE])
  expect((await ask("/")).status).toBe(401)
})

it("says at the start that the website is missing", () => {
  rmSync(join(root, "web/site"), { recursive: true })
  expect(() => createApp({ vault, webDir: join(root, "web"), site: true })).toThrow("site")
  expect(() => createApp({ vault, site: true })).toThrow()
})

it("stops an address that guesses passwords for a minute", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  const guess = (from: string, password: string) => ask("/app/api/files", { headers: { authorization: `Basic ${btoa(`fermate:${password}`)}` } }, from)
  for (let i = 0; i < 20; i++) expect((await ask("/app/", {}, "203.0.113.1")).status).toBe(401)
  for (let i = 0; i < 10; i++) expect((await guess("203.0.113.1", `guess ${i}`)).status).toBe(401)
  const stopped = await guess("203.0.113.1", "pw")
  expect([stopped.status, stopped.headers.get("retry-after")]).toEqual([429, "60"])
  // What a visitor writes into this header comes before the address that the proxy sees.
  expect((await guess("198.51.100.9, 203.0.113.1", "pw")).status).toBe(429)
  expect((await guess("203.0.113.2", "pw")).status).toBe(200)
  expect((await ask("/", {}, "203.0.113.1")).status).toBe(200)
  vi.advanceTimersByTime(59_000)
  expect((await guess("203.0.113.1", "pw")).status).toBe(429)
  vi.advanceTimersByTime(1000)
  expect((await guess("203.0.113.1", "pw")).status).toBe(200)
  for (let i = 0; i < 9; i++) await guess("203.0.113.1", "wrong")
  expect((await guess("203.0.113.1", "pw")).status).toBe(200)
})
