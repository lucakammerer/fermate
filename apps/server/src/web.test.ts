import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Vault } from "@fermate/core/node"
import type { Hono } from "hono"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createApp } from "./index"

const login = { authorization: `Basic ${btoa("fermate:pw")}` }
let root: string
let vault: Vault
let app: Hono

/** As a proxy asks: http inside, with the name of the website and the address of the visitor. */
const ask = (path: string, init: RequestInit = {}, from = "203.0.113.7", more: Record<string, string> = {}) =>
  app.request(`http://fermate.example${path}`, { ...init, headers: { "x-forwarded-for": from, "x-forwarded-proto": "https", ...(init.headers as Record<string, string>), ...more } })
const startOf = (page: string) => JSON.parse(/<script type="application\/json" id="start">(.*?)<\/script><\/body>/.exec(page)![1]) as Record<string, unknown>

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "fermate-web-"))
  const files = {
    "vault/Secret.md": "secret words >> hidden </script><b> $& $'\n",
    "vault/a.svg": "<svg/>",
    "web/index.html": '<html data-base="/"><link href="/icon.svg"><script src="/assets/app-1.js"></script><body></body>',
    "web/assets/app-1.js": "app()",
    "web/site/index.html": "website",
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  vault = await Vault.open(join(root, "vault"))
  vi.stubEnv("FERMATE_PASSWORD", "pw")
  app = createApp({ vault, webDir: join(root, "web") })
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
  await vault.close()
  rmSync(root, { recursive: true, force: true })
})

it("shows nothing but its health without the password, and no website", async () => {
  const routes = [...new Set(app.routes.map((r) => r.path.replaceAll("*", "Secret.md")))].filter((path) => path !== "/api/health")
  expect(routes).toContain("/api/upload")
  for (const path of [...routes, "/", "/note/Secret.md", "/assets/app-1.js", "//api/files", "/api/health/../files", "/..%2f..%2fvault/Secret.md"]) {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      const body = method === "GET" ? undefined : JSON.stringify({ path: "Secret.md", content: "lost", markdown: "lost" })
      expect((await ask(`${path}?path=Secret.md&target=Secret&q=secret`, { method, body })).status, `${method} ${path}`).toBe(401)
    }
  }
  expect(vault.read("Secret.md").content).toContain("secret words")
  expect(await (await ask("/", { headers: login })).text()).toContain("data-base")
})

it("puts the answers for the first picture into the page as the API gives them", async () => {
  const page = await ask("/note/Secret.md", { headers: login })
  const html = await page.text()
  expect(html).toContain('<html data-base="/"><link href="/icon.svg"><script src="/assets/app-1.js"></script><body>')
  const start = startOf(html)
  expect(Object.keys(start)).toEqual(expect.arrayContaining(["/api/files", "/api/courses", "/api/file?path=Secret.md"]))
  for (const [url, answer] of Object.entries(start)) if (!/cards|due/.test(url)) expect(answer, url).toEqual(await (await ask(url, { headers: login })).json())
  // A note that is not there is no reason to show no page.
  const gone = startOf(await (await ask("/note/Gone.md", { headers: login })).text())
  expect([Object.keys(gone).includes("/api/files"), Object.keys(gone).includes("/api/file?path=Gone.md")]).toEqual([true, false])
})

it("serves the files of the app and of the vault whole, and no others", async () => {
  writeFileSync(join(root, "vault/big.pdf"), Buffer.alloc(200_000, 7))
  const get = async (path: string) => {
    const res = await ask(path, { headers: login })
    return [res.status, res.headers.get("content-length"), Buffer.from(await res.arrayBuffer())] as const
  }
  expect(await get("/assets/app-1.js")).toEqual([200, "5", Buffer.from("app()")])
  expect(await get("/api/raw?path=big.pdf")).toEqual([200, "200000", Buffer.alloc(200_000, 7)])
  for (const path of ["", "gone.pdf", "../web/index.html", ".fermate/index.db", ".fermate"]) expect((await get(`/api/raw?path=${path}`))[0], path).toBeGreaterThanOrEqual(400)
  mkdirSync(join(root, "vault/Folder"))
  expect((await get("/api/raw?path=Folder"))[0]).toBe(404)
})

it("runs the scripts of the app and none of a note", async () => {
  writeFileSync(join(root, "web/index.html"), "<script>theme()</script><script type=\"module\" src=\"/assets/app-1.js\"></script><body></body>")
  writeFileSync(join(root, "vault/a.js"), "stolen()")
  const policy = (await ask("/note/Secret.md", { headers: login })).headers.get("content-security-policy")
  expect(policy).toBe("script-src 'self' 'wasm-unsafe-eval' 'sha256-HASH'; object-src 'none'; base-uri 'none'; form-action 'none'".replace("HASH", createHash("sha256").update("theme()").digest("base64")))
  // A note could load this one, as it is at the same origin.
  expect((await ask("/api/raw?path=a.js", { headers: login })).headers.get("content-type")).toBe("application/octet-stream")
})

it("refuses writes that another website sends, also behind a proxy", async () => {
  const daily = async (from: Record<string, string>) => (await ask("/api/daily", { method: "POST", headers: { host: "fermate.example", ...login, ...from } })).status
  expect(await daily({ origin: "https://attacker.example", "sec-fetch-site": "cross-site" })).toBe(403)
  // https outside, http inside.
  expect(await daily({ origin: "https://fermate.example" })).toBe(200)
})

it("takes the token for /mcp and only there", async () => {
  vi.stubEnv("FERMATE_TOKEN", "tok")
  app = createApp({ vault, webDir: join(root, "web") })
  const post = async (path: string, authorization: string) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
    return (await ask(path, { method: "POST", headers: { authorization, accept: "application/json, text/event-stream", "content-type": "application/json" }, body })).status
  }
  expect(await post("/mcp", "Bearer tok")).toBe(200)
  expect(await post("/mcp", login.authorization)).not.toBe(200)
  expect(await post("/mcp/", "Bearer tok")).toBe(401)
  expect(await post("/api/daily", "Bearer tok")).toBe(401)
})

it("stops an address that guesses passwords for a minute", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  const guess = (from: string, password: string, more?: Record<string, string>) => ask("/api/files", { headers: { authorization: `Basic ${btoa(`fermate:${password}`)}` } }, from, more)
  for (let i = 0; i < 20; i++) expect((await ask("/", {}, "203.0.113.1")).status).toBe(401)
  for (let i = 0; i < 10; i++) expect((await guess("203.0.113.1", `guess ${i}`)).status).toBe(401)
  const stopped = await guess("203.0.113.1", "pw")
  expect([stopped.status, stopped.headers.get("retry-after")]).toEqual([429, "60"])
  // What a visitor writes into this header comes before the address that the proxy sees.
  expect((await guess("198.51.100.9, 203.0.113.1", "pw")).status).toBe(429)
  // Anyone but Cloudflare could write anything into this one.
  expect((await guess("203.0.113.1", "pw", { "cf-connecting-ip": "198.51.100.9" })).status).toBe(429)
  expect((await guess("203.0.113.2", "pw")).status).toBe(200)
  vi.advanceTimersByTime(59_000)
  expect((await guess("203.0.113.1", "pw")).status).toBe(429)
  vi.advanceTimersByTime(1000)
  expect((await guess("203.0.113.1", "pw")).status).toBe(200)
  for (let i = 0; i < 9; i++) await guess("203.0.113.1", "wrong")
  expect((await guess("203.0.113.1", "pw")).status).toBe(200)
})

it("stops many guesses that come at once", async () => {
  const guess = (password: string) => ask("/api/files", { headers: { authorization: `Basic ${btoa(`fermate:${password}`)}` } })
  const answers = await Promise.all([...Array.from({ length: 30 }, (_, i) => guess(`guess ${i}`)), guess("pw")])
  expect(answers.map((a) => a.status)).toEqual([...Array(10).fill(401), ...Array(21).fill(429)])
  expect(await answers.at(-1)!.text()).toBe("Too many wrong logins")
})

it.each<[string, (i: number) => string, (i: number) => string]>([
  ["a computer in the same network that makes up addresses", () => "192.168.1.23", (i) => `203.0.113.${i}`],
  ["a network with many IPv6 addresses", (i) => `2001:db8:5:${i.toString(16)}::1`, () => ""],
])("stops %s", async (_, peer, visitor) => {
  let last = 0
  for (let i = 0; i < 100; i++) {
    const headers = { authorization: `Basic ${btoa(`fermate:${i}`)}`, "x-forwarded-for": visitor(i) }
    const incoming = { socket: { remoteAddress: peer(i) } }
    for (let n = 0; n < 10; n++) last = (await app.request("http://fermate.example/api/files", { headers }, { incoming })).status
  }
  expect(last).toBe(429)
})

it("lets nobody lock out an address that has logged in by guessing from others behind the same proxy", async () => {
  const status = async (visitor: string, password: string) => {
    const headers = { authorization: `Basic ${btoa(`fermate:${password}`)}`, "x-forwarded-for": visitor }
    return (await app.request("http://fermate.example/api/files", { headers }, { incoming: { socket: { remoteAddress: "172.18.0.2" } } })).status
  }
  expect(await status("203.0.113.7", "pw")).toBe(200)
  for (let i = 0; i < 100; i++) await status(`198.51.100.${i}`, "wrong")
  expect(await status("198.51.100.200", "pw")).toBe(429)
  expect(await status("203.0.113.7", "pw")).toBe(200)
})

it("refuses bodies that are too large, and more pages with events than anyone has open", async () => {
  const post = (path: string, size: number) => ask(path, { method: "POST", headers: { ...login, "content-length": String(size) }, body: "{}" })
  expect((await post("/api/file", 30_000_000)).status).toBe(413)
  expect((await post("/mcp", 30_000_000)).status).toBe(413)
  expect((await post("/api/upload?name=a.pdf", 30_000_000)).status).toBe(200)
  expect((await post("/api/upload?name=b.pdf", 200_000_000)).status).toBe(413)
  const pages = []
  for (let i = 0; i < 201; i++) pages.push(await ask("/api/events", { headers: login }))
  expect([pages[199].status, pages[200].status]).toEqual([200, 503])
  await Promise.all(pages.map((page) => page.body?.cancel()))
  await vi.waitFor(async () => {
    const page = await ask("/api/events", { headers: login })
    await page.body?.cancel()
    expect(page.status).toBe(200)
  })
})

it("takes the address of a visitor only from a proxy that is near", async () => {
  const guess = async (peer: string, visitor: string) => {
    const headers = { authorization: `Basic ${btoa("fermate:wrong")}`, "x-forwarded-for": visitor }
    return (await app.request("http://fermate.example/api/files", { headers }, { incoming: { socket: { remoteAddress: peer } } })).status
  }
  for (const [peer, last] of [["198.51.100.7", 429], ["2001:db8::7", 429], ["::ffff:198.51.100.8", 429], ["::ffff:172.18.0.2", 401], ["127.0.0.1", 401]] as const) {
    for (let i = 0; i < 10; i++) await guess(peer, `203.0.${peer.length}.${i}`)
    expect(await guess(peer, `203.0.${peer.length}.99`), peer).toBe(last)
  }
})

it.each([
  ["behind Cloudflare each visitor", "172.70.1.2", "198.51.100.1", "198.51.100.2", 200],
  ["behind Cloudflare the same visitor from another of its servers", "172.70.1.2", "198.51.100.1", "198.51.100.1", 429],
  ["the network of an IPv6 address", "2a06:98c0::1", "2001:db8:1:2::1", "2001:db8:1:2:ffff:1:2:3", 429],
  ["another IPv6 network", "2a06:98c0::1", "2001:db8:1:2::1", "2001:db8:1:3::1", 200],
])("counts wrong logins for %s", async (_, cloudflare, guesses, asks, expected) => {
  const from = (visitor: string, password: string, server = cloudflare) => ask("/api/files", { headers: { authorization: `Basic ${btoa(`fermate:${password}`)}` } }, server, { "cf-connecting-ip": visitor })
  for (let i = 0; i < 10; i++) await from(guesses, "wrong")
  expect((await from(asks, "pw", cloudflare.includes(":") ? cloudflare : "172.71.9.9")).status).toBe(expected)
})
