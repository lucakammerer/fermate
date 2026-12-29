// Large bodies over real connections: tsx recheck/http.ts
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright-core"
import { startServer } from "../apps/server/src/index"
import { Vault } from "../packages/core/src/node/index"

const dir = mkdtempSync(join(tmpdir(), "http-"))
writeFileSync(join(dir, "a.md"), "- a >> b\n")
const vault = await Vault.open(dir)
const server = await startServer({ vault, port: 0, hostname: "127.0.0.1" })
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
const file = join(tmpdir(), "body")
const curl = async (name: string, path: string, size: number, ...more: string[]) => {
  writeFileSync(file, Buffer.alloc(size, 65))
  // Not at once, as this process is the server.
  const { spawn } = await import("node:child_process")
  const child = spawn("curl", ["-sS", "-m", "60", "-w", " %{http_code}", "--data-binary", `@${file}`, ...more, url + path], { stdio: ["ignore", "pipe", "pipe"] })
  let out = ""
  child.stdout.on("data", (d) => (out += d))
  child.stderr.on("data", (d) => (out += d))
  await new Promise((r) => child.on("close", r))
  console.log(`${name}: ${out.slice(0, 200)} rss ${Math.round(process.memoryUsage().rss / 1e6)} MB`)
}
const chunked = ["-H", "Transfer-Encoding: chunked"]
await curl("upload 90 MB", "/api/upload?name=a.pdf", 90e6)
await curl("upload 90 MB in chunks", "/api/upload?name=b.pdf", 90e6, ...chunked)
await curl("upload 120 MB", "/api/upload?name=c.pdf", 120e6)
await curl("upload 120 MB in chunks", "/api/upload?name=d.pdf", 120e6, ...chunked)
for (const f of vault.files()) console.log(f.path, statSync(join(dir, f.path)).size)
const mcp = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
for (const more of [[], chunked]) console.log("mcp", execOut(more))
function execOut(more: string[]) {
  writeFileSync(file, mcp)
  return new Promise((r) => {
    void import("node:child_process").then(({ execFile }) => execFile("curl", ["-sS", "-m", "20", "-H", "Content-Type: application/json", "-H", "Accept: application/json, text/event-stream", "--data-binary", `@${file}`, ...more, `${url}/mcp`], (_e, out, err) => r((out + err).slice(0, 120))))
  }).then((x) => console.log("mcp answer", x))
}
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const page = await browser.newPage()
await page.goto(`${url}/api/health`)
for (const size of [90e6, 120e6, 300e6]) {
  console.log(`browser ${size / 1e6} MB`, await page.evaluate(async (size) => {
    try {
      const res = await fetch("/api/upload?name=x.pdf", { method: "POST", body: new File([new Uint8Array(size)], "x.pdf") })
      return `${res.status} ${await res.text()}`
    } catch (e) {
      return `${e}`
    }
  }, size))
}
await browser.close()
void execFileSync
void readFileSync
process.exit(0)
