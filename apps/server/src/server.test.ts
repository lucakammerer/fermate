import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { APP_NAME } from "@fermate/core"
import { Vault } from "@fermate/core/node"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { expect, it } from "vitest"
import { createApp, startServer } from "./index"

it("serves MCP over HTTP and maps write conflicts to 409", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-http-"))
  cpSync(join(import.meta.dirname, "../../../demo-vault"), dir, { recursive: true, filter: (s) => !s.includes(".fermate") })
  const vault = await Vault.open(dir)
  const server = await startServer({ vault, port: 0 })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    const client = new Client({ name: "http-test", version: "1" })
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)))
    const r = (await client.callTool({ name: "search", arguments: { query: "pipeline" } })) as { content: { text: string }[] }
    expect(JSON.parse(r.content[0].text)[0].path).toBe("Rechnerarchitektur/04 Pipelining.md")
    await client.close()

    const put = (baseHash: string) => fetch(`${base}/api/file`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: "Inbox.md", content: "x\n", baseHash }) })
    expect((await put("stale")).status).toBe(409)
  } finally {
    server.close()
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it("grades a card as it was shown and undoes the review it is asked to", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-review-"))
  writeFileSync(join(dir, "Bio.md"), "- Nucleus >> DNA ^g-aaaaaa\n- Ribosome >> RNA ^g-bbbbbb\n- Golgi >> Vesicles ^g-cccccc\n")
  const vault = await Vault.open(dir)
  try {
    const app = createApp({ vault })
    const post = async (path: string, body?: object) => {
      const r = await app.request(path, { method: "POST", body: body && JSON.stringify(body) })
      return { status: r.status, body: await r.json() }
    }
    const grade = (key: string, more: object) => post("/api/grade", { key, rating: 3, ...more })
    const ids = () => vault.reviewEntries().map((e) => ("undo" in e ? `undo ${e.undo}` : e.id))
    await grade("g-aaaaaa:f", { id: "r1", reps: 0 })
    expect(await grade("g-aaaaaa:f", { id: "r1", reps: 0 })).toMatchObject({ status: 200, body: { reps: 1 } })
    expect(await grade("g-aaaaaa:f", { id: "r2", reps: 0 })).toEqual({ status: 409, body: { error: "graded" } })
    expect((await grade("g-aaaaaa:f", { id: 7 })).status).toBe(400)
    await grade("g-bbbbbb:f", { id: "r3", reps: 0 })
    expect((await post("/api/undo", { id: "r1" })).body).toMatchObject({ card: { key: "g-aaaaaa:f", reps: 0 } })
    expect(ids()).toEqual(["r1", "r3", "undo r1"])
    // As a page from before the update sends them.
    await grade("g-aaaaaa:f", {})
    await post("/api/undo")
    expect(ids()).toHaveLength(5)
    expect((await post("/api/undo")).body).toMatchObject({ card: { key: "g-bbbbbb:f", reps: 0 } })
    // Given an hour before it could be sent.
    await grade("g-bbbbbb:f", { id: "r4", reps: 0, ago: 3_600_000 })
    expect(Date.now() - Date.parse(vault.reviewEntries().at(-1)!.ts)).toBeGreaterThan(3_500_000)
    // The clock was set since then.
    for (const [i, ago] of [60 * 365 * 86_400_000, 1e15, 1e300].entries()) expect(await grade("g-cccccc:f", { ago })).toMatchObject({ status: 200, body: { reps: i + 1 } })
    expect((await grade("g-cccccc:f", { ago: "3600000" })).status).toBe(400)
  } finally {
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it("locks everything but health behind the password and /mcp behind the token", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-auth-"))
  const vault = await Vault.open(dir)
  process.env.FERMATE_PASSWORD = "pw"
  process.env.FERMATE_TOKEN = "tok"
  try {
    const app = createApp({ vault })
    const basic = { authorization: `Basic ${btoa("fermate:pw")}` }
    expect((await app.request("/api/health")).status).toBe(200)
    const refused = await app.request("/api/files")
    expect([refused.status, refused.headers.get("www-authenticate")]).toEqual([401, `Basic realm="${APP_NAME}"`])
    expect((await app.request("/api/files", { headers: basic })).status).toBe(200)
    expect((await app.request("/mcp", { method: "POST" })).status).toBe(401)
  } finally {
    delete process.env.FERMATE_PASSWORD
    delete process.env.FERMATE_TOKEN
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it("tells the web app where a link leads and what its anchor is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-links-"))
  mkdirSync(join(dir, "Bio"))
  for (const path of ["README.md", "Bio/README.md", "Bio/a.md", "C# basics.md"]) writeFileSync(join(dir, path), "")
  const vault = await Vault.open(dir)
  try {
    const app = createApp({ vault })
    const resolve = async (target: string, markdown = false) => (await app.request(`/api/resolve?${new URLSearchParams({ target, from: "Bio/a.md", markdown: String(markdown) })}`)).json()
    expect(await resolve("README.md#Top", true)).toEqual({ path: "Bio/README.md", anchor: "#Top" })
    expect(await resolve("README.md#Top")).toEqual({ path: "README.md", anchor: "#Top" })
    expect(await resolve("C# basics#Types")).toEqual({ path: "C# basics.md", anchor: "#Types" })
    expect(await resolve("C")).toEqual({ path: null, anchor: "" })
  } finally {
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it("rejects foreign Host headers without a password", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-host-"))
  const vault = await Vault.open(dir)
  try {
    const app = createApp({ vault })
    expect((await app.request("http://127.0.0.1:4747/api/files")).status).toBe(200)
    expect((await app.request("http://attacker.example:4747/api/files")).status).toBe(403)
  } finally {
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it("keeps the text of a PDF highlight and of its card as text", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-highlight-"))
  const vault = await Vault.open(dir)
  try {
    const app = createApp({ vault })
    const post = (url: string, body: unknown) => app.request(`http://127.0.0.1${url}`, { method: "POST", body: JSON.stringify(body) })
    const highlight = (body: object) => post("/api/highlight", { pdf: "C++.pdf", page: 2, text: "std::move is a cast", ...body })
    expect((await highlight({})).status).toBe(200)
    expect(vault.cards()).toEqual([])
    expect((await highlight({ card: { front: "What does std::move do?", back: "casts" } })).status).toBe(200)
    expect(vault.cards().map((c) => [c.front, c.back])).toEqual([["What does `std::move` do?", "casts"]])
    expect((await highlight({ card: { front: "What does std::move do?", back: " " } })).status).toBe(400)
    expect((await post("/api/cards", { path: "C++ highlights.md", cards: [{ front: "no gap", type: "cloze" }] })).status).toBe(400)
    expect(vault.cards()).toHaveLength(1)
  } finally {
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it("begins the note of a PDF only once when two highlights arrive together", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-pdf-"))
  const vault = await Vault.open(dir)
  try {
    const app = createApp({ vault })
    const highlight = (text: string) => app.request("http://127.0.0.1/api/highlight", { method: "POST", body: JSON.stringify({ pdf: "Bio.pdf", page: 1, text }) })
    await Promise.all(["Nucleus", "Membrane"].map(highlight))
    const note = vault.read("Bio highlights.md").content.replace(/ \^g-\w{6}/g, "")
    expect(note).toBe(`---\nsource: "[[Bio.pdf]]"\n---\n# Bio\n\n- Nucleus [[Bio.pdf#page=1]]\n- Membrane [[Bio.pdf#page=1]]\n`)
  } finally {
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it("counts all due cards after a long break", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-due-"))
  writeFileSync(join(dir, "Bio.md"), Array.from({ length: 605 }, (_, n) => `- a${n} >> b ^g-${n}\n`).join(""))
  const vault = await Vault.open(dir)
  try {
    await vault.importReviews(Array.from({ length: 600 }, (_, n) => ({ id: `r${n}`, key: `g-${n}:f`, rating: 3, ts: "2026-01-01T08:00:00Z" })))
    const stats = await createApp({ vault }).request("/api/stats")
    expect(await stats.json()).toMatchObject({ queue: 605, newToday: 5 })
  } finally {
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each([undefined, "pw"])("refuses writes that another website sends, password %s", async (password) => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-origin-"))
  const vault = await Vault.open(dir)
  if (password) process.env.FERMATE_PASSWORD = password
  try {
    const app = createApp({ vault })
    const post = async (path: string, from: object) =>
      (await app.request(`http://localhost:4747${path}`, { method: "POST", headers: { host: "localhost:4747", authorization: `Basic ${btoa("fermate:pw")}`, ...from } })).status
    for (const from of [
      { origin: "https://attacker.example", "sec-fetch-site": "cross-site" },
      { origin: "http://localhost:3000", "sec-fetch-site": "same-site" },
      // Browsers only send the site to https and to this computer.
      { origin: "https://attacker.example" },
      { origin: "http://localhost:3000" },
      { origin: "null" },
    ])
      for (const path of ["/api/daily", "/api/undo", "/api/upload?name=a.pdf", "/mcp"]) expect(await post(path, from), `${path} ${JSON.stringify(from)}`).toBe(403)
    expect(existsSync(join(dir, "Daily")) || existsSync(join(dir, "Attachments"))).toBe(false)

    const own = "http://localhost:4747"
    for (const from of [{}, { origin: own, "sec-fetch-site": "same-origin" }, { origin: own }, { origin: "https://localhost:4747" }]) expect(await post("/api/daily", from), JSON.stringify(from)).toBe(200)
  } finally {
    delete process.env.FERMATE_PASSWORD
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
