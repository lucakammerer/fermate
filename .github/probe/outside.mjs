// The parts of e2e.mjs in which another program writes, many times.
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import playwright from "playwright-core"
import { connected, watch } from "../../scripts/connected.mjs"
const [name, rounds, ...command] = process.argv.slice(2)
const vault = mkdtempSync(join(tmpdir(), "outside-"))
const base = "http://127.0.0.1:20901"
const server = spawn(command[0], command.slice(1), { env: { ...process.env, FERMATE_VAULT: vault, FERMATE_WEB_DIR: "apps/web/dist", PORT: "20901" }, stdio: ["ignore", "ignore", "inherit"] })
while (!(await fetch(`${base}/api/health`).catch(() => null))) await sleep(50)
const browser = await playwright[process.env.BROWSER].launch()
const until = async (ok, ms = 6000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ok()) return true
  return false
}
let [unseen, misplaced] = [0, 0]
for (let i = 0; i < Number(rounds); i++) {
  const path = `Outside ${i}.md`
  const read = () => readFileSync(join(vault, path), "utf8")
  writeFileSync(join(vault, path), "# Note\n\nstart\n")
  await until(async () => (await (await fetch(`${base}/api/files`)).json()).some((f) => f.path === path))
  const context = await browser.newContext({ serviceWorkers: process.env.BROWSER === "webkit" ? "block" : "allow" })
  const tab = await context.newPage()
  const log = []
  const note = (t) => log.push(`${Date.now() % 1000000} ${t}`)
  tab.on("console", (m) => note(m.text()))
  await watch(tab)
  await tab.addInitScript(() => {
    const { EventSource } = window
    window.EventSource = class extends EventSource {
      constructor(url) {
        super(url)
        this.addEventListener("message", (m) => console.log("EVENT", m.data))
      }
    }
  })
  tab.on("request", (r) => /api\/file(\?|$)/.test(r.url()) && note(`> ${r.method()} ${r.postData() ?? ""}`))
  tab.on("response", async (r) => /api\/file(\?|$)/.test(r.url()) && note(`< ${r.status()} ${r.request().method()} ${await r.text().catch(() => "")}`))
  await tab.goto(`${base}/note/${encodeURIComponent(path)}`, { waitUntil: "networkidle" })
  await connected(tab)
  await tab.locator("main .cm-line", { hasText: "start" }).first().click()
  await tab.keyboard.press("End")
  await tab.keyboard.type(" mine")
  await until(() => read().includes("start mine"))
  note("THEIRS")
  writeFileSync(join(vault, path), "# Note\n\nABOVE\nstart mine\nBELOW\n")
  const seen = await until(() => tab.evaluate(() => document.querySelector(".cm-content").innerText.includes("BELOW")))
  note("SEEN")
  await tab.keyboard.type(" too")
  const good = seen && (await until(() => read().includes("ABOVE\nstart mine too\nBELOW"), 4000))
  if (!seen) unseen++
  else if (!good) misplaced++
  if (!good && (seen ? misplaced : unseen) <= 2) {
    console.log("OUTSIDE file", JSON.stringify(read()), "editor", JSON.stringify(await tab.locator("main .cm-content").innerText()), "alerts", await tab.locator("main [role=alert]").allInnerTexts())
    for (const l of log) console.log("OUTSIDE", l)
  }
  await context.close()
}
console.log(`OUTSIDE ${name} ${process.env.BROWSER}: ${unseen} not seen and ${misplaced} misplaced of ${rounds}`)
server.kill()
await browser.close()
process.exit(0)
