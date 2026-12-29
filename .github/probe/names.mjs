// What Playwright reports as an error of the page, for each way in which a request can fail.
import { spawn } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { connect, createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import playwright from "playwright-core"

const engine = process.env.BROWSER
const browser = await playwright[engine].launch()
console.log(`NAMES ${engine} ${browser.version()}`)
const vault = mkdtempSync(join(tmpdir(), "names-"))
writeFileSync(join(vault, "Other.md"), "- other\n")
const server = spawn(process.execPath, ["packages/cli/dist/fermate.js", "serve", "--port", "4801"], { env: { ...process.env, FERMATE_VAULT: vault, FERMATE_WEB_DIR: "apps/web/dist" }, stdio: "ignore" })
while (!(await fetch("http://127.0.0.1:4801/api/health").catch(() => null))) await sleep(50)
let gone = false
const open = new Set()
const proxy = createServer((client) => {
  if (gone) return client.destroy()
  const up = connect(4801, "127.0.0.1")
  client.pipe(up).pipe(client)
  for (const s of [client, up]) open.add(s), s.on("error", () => {}).on("close", () => (open.delete(s), client.destroy(), up.destroy()))
})
await new Promise((resolve) => proxy.listen(4802, "127.0.0.1", resolve))

const ways = {
  "caught import": () => void import("/assets/none.js").catch(() => {}),
  "caught fetch, service worker": () => void fetch("/none.svg").catch(() => {}),
  "caught fetch, api": () => void fetch("/api/files").catch(() => {}),
  "picture": () => void document.body.append(Object.assign(new Image(), { src: "/none.png" })),
  "UNCAUGHT import": () => void import("/assets/none.js"),
  "UNCAUGHT fetch, service worker": () => void fetch("/none.svg"),
  "UNCAUGHT fetch, api": () => void fetch("/api/files"),
  "UNCAUGHT throw": () => void setTimeout(() => { throw new TypeError("Load failed") }),
}
const context = await browser.newContext()
for (const [way, run] of Object.entries(ways)) {
  gone = false
  const tab = await context.newPage()
  await tab.goto("http://127.0.0.1:4802/note/Other.md", { waitUntil: "networkidle" })
  await tab.waitForFunction(() => navigator.serviceWorker.controller)
  await sleep(1500)
  const seen = []
  gone = true
  for (const s of open) s.destroy()
  await sleep(700)
  tab.on("pageerror", (e) => seen.push(`pageerror name=${JSON.stringify(e.name)} message=${JSON.stringify(e.message)}`))
  tab.on("console", (m) => seen.push(`console ${m.type()} ${JSON.stringify(m.text())}`))
  await tab.evaluate(run)
  await sleep(1000)
  console.log(`NAMES ${engine} == ${way}`)
  for (const line of seen) console.log(`NAMES ${engine}    ${line}`)
  await tab.close()
}
await browser.close()
server.kill()
process.exit(0)
