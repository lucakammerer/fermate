// Where the marked text of a PDF goes when it is marked right after the PDF was opened.
import { spawn } from "node:child_process"
import { cpSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import playwright from "playwright-core"
const engine = process.env.BROWSER
const vault = mkdtempSync(join(tmpdir(), "pdf-"))
cpSync("demo-vault", vault, { recursive: true })
writeFileSync(join(vault, "Rechnerarchitektur/Marks.md"), "# Marks\n")
const server = spawn(process.execPath, ["packages/cli/dist/fermate.js", "serve", "--port", "4801"], { env: { ...process.env, FERMATE_VAULT: vault, FERMATE_WEB_DIR: "apps/web/dist" }, stdio: "ignore" })
while (!(await fetch("http://127.0.0.1:4801/api/health").catch(() => null))) await sleep(50)
const browser = await playwright[engine].launch()
let bad = 0
const times = Number(process.env.TIMES)
let shown = 0
for (let i = 0; i < times; i++) {
  const page = await browser.newPage({ serviceWorkers: engine === "webkit" ? "block" : "allow", viewport: { width: 1280, height: 1200 }, locale: "en-US" })
  await page.goto("http://127.0.0.1:4801/note/Rechnerarchitektur%2FMarks.md", { waitUntil: "networkidle" })
  await page.waitForSelector("main .cm-content")
  await page.evaluate(() => {
    const t0 = performance.now()
    window.told = []
    const tell = (what) => window.told.push(`${Math.round(performance.now() - t0)} ${what}`)
    const sel = () => JSON.stringify(getSelection().toString().slice(0, 30))
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.target.classList?.contains("pdf-page")) tell(`page ${m.target.dataset.page} +${m.addedNodes.length} -${m.removedNodes.length} width ${m.target.clientWidth} selection ${sel()}`)
        for (const n of [...m.addedNodes, ...m.removedNodes]) if (n.classList?.contains("marking")) tell(`toolbar ${n.isConnected ? "comes" : "goes"}`)
      }
    }).observe(document.body, { childList: true, subtree: true })
    addEventListener("keydown", (e) => tell(`key ${e.shiftKey ? "Shift+" : ""}${e.key} on ${document.activeElement.className || document.activeElement.tagName} selection ${sel()}`), true)
    addEventListener("scroll", (e) => tell(`scroll ${e.target.className} selection ${sel()}`), true)
  })
  await page.locator(".topbar button[aria-label='More']").focus()
  await page.keyboard.press("Enter")
  await page.waitForSelector("[role=menuitem]")
  for (let n = 0; n < 9 && !(await page.evaluate(() => document.activeElement.textContent.includes("PDF beside"))); n++) await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await page.locator("[data-pane=side] .textLayer span", { hasText: "temporal locality" }).waitFor()
  await sleep((i % 10) * 40)
  await page.evaluate(() => window.told.push("--- text is there"))
  for (let n = 0; n < 4 && !(await page.evaluate(() => document.activeElement.matches("[data-pane=side] .pdf-text"))); n++) await page.keyboard.press("Tab")
  const chosen = () => page.evaluate(() => window.getSelection().toString().trim())
  for (let n = 0; n < 9 && !(await chosen()).includes("temporal locality"); n++) await page.keyboard.press("ArrowDown")
  for (const key of ["Shift+ArrowDown", "Shift+ArrowUp", "ArrowRight", "Enter", "Tab", "Enter"]) await page.keyboard.press(key)
  const ok = await page.waitForSelector("dialog[open] textarea", { timeout: 3000 }).then(() => true, () => false)
  if (!ok) bad++
  const words = ok ? await page.evaluate(() => document.querySelector("dialog[open]").innerText.replace(/\s+/g, " ").slice(0, 160)) : ""
  if (!ok || i === 0 || !words.includes("exploits temporal")) {
    if (shown++ < 4) for (const line of [`PDF ${engine} run ${i} ${ok ? "ok" : "BAD"} ${words}`, ...(await page.evaluate(() => window.told)).map((l) => `PDF   ${l}`)]) console.log(line)
    else console.log(`PDF ${engine} run ${i} ${ok ? "ok" : "BAD"} ${words}`)
  }
  await page.close()
}
console.log(`PDF ${engine} ${bad} of ${times} without the form`)
await browser.close()
server.kill()
process.exit(0)
