import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs"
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

it.each([undefined, "pw"])("refuses writes that another website sends, password %s", async (password) => {
  const dir = mkdtempSync(join(tmpdir(), "gyrus-origin-"))
  const vault = await Vault.open(dir)
  if (password) process.env.GYRUS_PASSWORD = password
  try {
    const app = createApp({ vault })
    const post = async (path: string, from: object) =>
      (await app.request(`http://localhost:4747${path}`, { method: "POST", headers: { host: "localhost:4747", authorization: `Basic ${btoa("gyrus:pw")}`, ...from } })).status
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
    delete process.env.GYRUS_PASSWORD
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
