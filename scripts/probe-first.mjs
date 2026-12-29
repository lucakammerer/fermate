// What stands on the page after each step of its start.
import playwright from "playwright-core"

const engine = process.env.BROWSER
const browser = await playwright[engine].launch()
const context = await browser.newContext({ locale: "en-US", viewport: { width: 1280, height: 900 }, serviceWorkers: "block" })
await context.addInitScript(() => {
  window.steps = []
  const see = (what) => {
    const text = (el) => document.querySelector(el)?.innerText?.length ?? -1
    const now = `${what} root ${text("#root")} main ${text("main")} path ${text(".path")}/${document.querySelector(".path")?.textContent.length ?? -1} tools ${text(".tools")}`
    if (window.steps.at(-1)?.replace(/^\S+ /, "") !== now) window.steps.push(`${performance.now().toFixed(1)} ${now}`)
  }
  new window.MutationObserver(() => see("changed")).observe(document, { childList: true, subtree: true })
  const frame = () => (see("frame"), window.steps.length < 60 && window.requestAnimationFrame(frame))
  window.requestAnimationFrame(frame)
})
for (const path of ["/", "/plan", "/notes"])
  for (let i = 0; i < 3; i++) {
    const tab = await context.newPage()
    await tab.goto(`http://127.0.0.1:4747${path}`, { waitUntil: "networkidle" })
    console.log(`FIRST ${engine} ${path}\n   ${(await tab.evaluate(() => window.steps)).slice(-14).join("\n   ")}`)
    await tab.close()
  }
await browser.close()
