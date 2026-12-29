import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import playwright from "playwright-core"
const base = "http://127.0.0.1:4747"
const vault = ".run/demo-vault"
const engine = process.env.BROWSER
const browser = await playwright[engine].launch()
const context = await browser.newContext()
await context.addInitScript(() => {
  const log = (x) => localStorage.setItem("log", `${localStorage.getItem("log") ?? ""}\n${Math.round(performance.now())} ${x}`)
  log(`START ${location.pathname}`)
  for (const type of ["blur", "focusin", "focusout", "pagehide", "pageshow", "beforeunload", "unload", "visibilitychange"]) window.addEventListener(type, (e) => log(`${type} ${e.target?.tagName ?? "window"} ${e.persisted ?? ""} title=${localStorage.getItem("fermate.title")}`), true)
  const real = window.fetch
  window.fetch = async (...a) => {
    if (a[1]?.method && a[1].method !== "GET") log(`fetch ${a[1].method} ${a[0]} ${a[1].body}`)
    return real(...a).catch((e) => {
      log(`fetch failed ${a[0]} ${e}`)
      throw e
    })
  }
})
mkdirSync(vault, { recursive: true })
writeFileSync(join(vault, "Untitled.md"), "start\n")
await new Promise((r) => setTimeout(r, 1000))
const tab = await context.newPage()
await tab.goto(`${base}/note/Untitled.md`, { waitUntil: "networkidle" })
await tab.locator("main .title [contenteditable]").click()
await tab.keyboard.press("End")
await tab.keyboard.type(" no more")
await tab.evaluate(() => localStorage.setItem("log", ""))
await tab.reload()
for (const ms of [500, 3000]) {
  await tab.waitForTimeout(ms)
  console.log(`PROBE ${engine}`, tab.url(), readdirSync(vault).filter((f) => /^Untitled/.test(f)), await tab.evaluate(() => localStorage.getItem("log")), await tab.locator("main").innerText())
}
await browser.close()
