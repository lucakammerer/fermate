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

it("grades a card as it was shown and undoes the review it is asked to", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gyrus-review-"))
  writeFileSync(join(dir, "Bio.md"), "- Nucleus >> DNA ^g-aaaaaa\n- Ribosome >> RNA ^g-bbbbbb\n")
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
  } finally {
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
