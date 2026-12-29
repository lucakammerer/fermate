// What is asked and kept when a page is left while its file gets a new name.
import { spawn } from "node:child_process"
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs"
import { connect, createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import playwright from "playwright-core"
const engine = process.env.BROWSER
const browser = await playwright[engine].launch()
let port = 4970
const run = async (way, wait, lag, leave) => {
  const at = port++
  const vault = mkdtempSync(join(tmpdir(), "check-"))
  writeFileSync(join(vault, "Old name.md"), "# Old name\n\ntext\n")
  writeFileSync(join(vault, "Other.md"), "- o\n")
  const server = spawn(process.execPath, ["packages/cli/dist/fermate.js", "serve", "--port", String(at)], { env: { ...process.env, FERMATE_VAULT: vault, FERMATE_WEB_DIR: "apps/web/dist" }, stdio: ["ignore", "ignore", "inherit"] })
  while (!(await fetch(`http://127.0.0.1:${at}/api/health`).catch(() => null))) await sleep(50)
  let now = 0
  const proxy = createServer((client) => {
    const up = connect(at, "127.0.0.1")
    client.on("data", (data) => setTimeout(() => up.write(data), now))
    up.pipe(client)
    client.on("error", () => {}).on("close", () => up.destroy())
    up.on("error", () => {}).on("close", () => client.destroy())
  })
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r))
  const base = `http://127.0.0.1:${proxy.address().port}`
  const context = await browser.newContext({ locale: "en-US" })
  const start = Date.now()
  const lines = []
  const note = (text) => lines.push(`${Date.now() - start} ${text}`)
  const open = async (path) => {
    const tab = await context.newPage()
    tab.on("request", (r) => r.method() !== "GET" && note(`> ${r.method()} ${new URL(r.url()).pathname}`))
    tab.on("response", (r) => r.request().method() !== "GET" && note(`< ${r.status()} ${new URL(r.url()).pathname}`))
    tab.on("requestfailed", (r) => r.method() !== "GET" && note(`x ${new URL(r.url()).pathname} ${r.failure()?.errorText}`))
    tab.on("console", (m) => m.text().startsWith("HERE") && note(m.text()))
    await tab.goto(base + path, { waitUntil: "networkidle" })
    return tab
  }
  await context.addInitScript(() => {
    const [set, remove] = [Storage.prototype.setItem, Storage.prototype.removeItem]
    Storage.prototype.setItem = function (k, v) {
      if (k === "fermate.title") console.log(`HERE title kept ${v}`)
      return set.call(this, k, v)
    }
    Storage.prototype.removeItem = function (k) {
      if (k === "fermate.title" && this.getItem(k)) console.log("HERE title taken")
      return remove.call(this, k)
    }
    addEventListener("pagehide", () => console.log("HERE pagehide"))
  })
  const tab = await open("/note/Old%20name")
  await tab.goto(`${base}/note/Old%20name.md`, { waitUntil: "networkidle" })
  now = lag
  await tab.locator("h1.title [role=textbox]").click()
  await tab.keyboard.press("ControlOrMeta+A")
  await tab.keyboard.type("New name")
  note("typed")
  if (way !== "link") await tab.keyboard.press("Enter")
  else await tab.locator('aside.side a[title="Other.md"]').click()
  await sleep(wait)
  note("leaves")
  await leave(tab)
  await sleep(4000)
  now = 0
  const kept = await (await open("/note/Other.md")).evaluate(() => localStorage.getItem("fermate.title"))
  await sleep(2500)
  console.log(`RESULT ${engine} ${way}, after ${wait} ms, lag ${lag}: ${readdirSync(vault).filter((p) => p.endsWith(".md")).join(" | ")}, still kept ${kept}\n    ${lines.join("\n    ")}`)
  await context.close()
  server.kill()
}
const close = (tab) => Promise.all([tab.waitForEvent("close"), tab.close({ runBeforeUnload: true })])
await run("enter", 700, 400, (tab) => tab.reload())
await run("enter", 700, 400, close)
await run("enter", 100, 400, (tab) => tab.reload())
await run("link", 150, 400, close)
process.exit()
