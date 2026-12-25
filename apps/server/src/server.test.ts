import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Vault } from "@gyrus/core/node"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { expect, it } from "vitest"
import { createApp, startServer } from "./index"

it("serves MCP over HTTP and maps write conflicts to 409", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gyrus-http-"))
  cpSync(join(import.meta.dirname, "../../../demo-vault"), dir, { recursive: true, filter: (s) => !s.includes(".gyrus") })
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

it("locks everything but health behind the password and /mcp behind the token", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gyrus-auth-"))
  const vault = await Vault.open(dir)
  process.env.GYRUS_PASSWORD = "pw"
  process.env.GYRUS_TOKEN = "tok"
  try {
    const app = createApp({ vault })
    const basic = { authorization: `Basic ${btoa("gyrus:pw")}` }
    expect((await app.request("/api/health")).status).toBe(200)
    expect((await app.request("/api/files")).status).toBe(401)
    expect((await app.request("/api/files", { headers: basic })).status).toBe(200)
    expect((await app.request("/mcp", { method: "POST" })).status).toBe(401)
  } finally {
    delete process.env.GYRUS_PASSWORD
    delete process.env.GYRUS_TOKEN
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it("rejects foreign Host headers without a password", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gyrus-host-"))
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

it("counts all due cards after a long break", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gyrus-due-"))
  writeFileSync(join(dir, "Bio.md"), Array.from({ length: 605 }, (_, n) => `- a${n} >> b ^g-${n}\n`).join(""))
  const vault = await Vault.open(dir)
  try {
    vault.importReviews(Array.from({ length: 600 }, (_, n) => ({ id: `r${n}`, key: `g-${n}:f`, rating: 3, ts: "2026-01-01T08:00:00Z" })))
    const stats = await createApp({ vault }).request("/api/stats")
    expect(await stats.json()).toMatchObject({ queue: 605, newToday: 5 })
  } finally {
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
