// Goes through the website and the demos as a visitor, and takes pictures.
import { readFileSync, readdirSync } from "node:fs"
import { URL } from "node:url"
import { chromium } from "playwright-core"

const url = "http://127.0.0.1:4751"
const out = process.argv[2]
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const check = (ok, msg) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${msg}`)
  if (!ok) process.exitCode = 1
}
const memory = () => {
  const says = (pid, file) => readFileSync(`/proc/${pid}/${file}`, "utf8")
  const pid = readdirSync("/proc").find((p) => /^\d+$/.test(p) && p !== String(process.pid) && /fermate\.js\0serve\0--port\0004751/.test(says(p, "cmdline")))
  return /VmRSS:\s+(\d+ kB)/.exec(says(pid, "status"))[1]
}
console.log("memory before", memory())
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "de-DE", colorScheme: "light" })
const page = await context.newPage()
page.on("pageerror", (e) => check(false, e.message))
const at = () => new URL(page.url()).pathname
const inWindow = page.frameLocator(".window iframe")

await page.goto(`${url}/`, { waitUntil: "networkidle" })
check((await inWindow.locator("h1").first().innerText()) === "Heute" && (await inWindow.getByText("Lineare Algebra").count()) > 0, "the German page shows the German demo")
await page.goto(`${url}/en`, { waitUntil: "networkidle" })
check((await inWindow.locator("h1").first().innerText()) === "Today" && (await inWindow.getByText("Linear Algebra").count()) > 0, "the English page shows the English demo, also in a German browser")
console.log("memory with both", memory())
await page.screenshot({ path: `${out}/en-light.png` })
await page.locator("header [data-open]").click()
await page.waitForURL("**/en/demo/")
await page.waitForLoadState("networkidle")
await page.screenshot({ path: `${out}/en-demo-light.png` })
await page.goto(`${url}/en/demo/note/Linear%20Algebra/Eigenvalues.md`, { waitUntil: "networkidle" })
await page.waitForTimeout(500)
await page.screenshot({ path: `${out}/en-demo-note.png` })
await page.getByText("End demo").click()
await page.waitForURL("**/en")
await inWindow.getByText("An eigenvector stays").waitFor()
check(true, "End demo leads to the English page, whose window goes on with the note")

// Somebody changes the language in the full window.
await page.goto(`${url}/en/demo/note/Linear%20Algebra/Eigenvalues.md`, { waitUntil: "networkidle" })
await page.locator(".cm-content").click()
await page.keyboard.press("Control+End")
await page.keyboard.type("Left behind")
await page.getByText("Settings").click()
await page.locator("dialog[open]").getByText("Deutsch").click()
await page.waitForURL("**/demo/")
await page.waitForLoadState("networkidle")
await page.waitForTimeout(1500)
check(at() === "/demo/" && (await page.locator("h1").first().innerText()) === "Heute" && (await page.getByText("Lineare Algebra").count()) > 0, "another language in the settings opens the other demo")
check((await page.locator("[role=alert]").count()) === 0 && !(await page.innerText("body")).includes("Eigenvalues"), "and no text of the first one turns up there")
await page.screenshot({ path: `${out}/de-demo-after-switch.png` })
await page.getByText("Demo beenden").click()
await page.waitForURL(`${url}/`)
await page.waitForLoadState("networkidle")
await page.goto(`${url}/en/demo/note/Linear%20Algebra/Eigenvalues.md`, { waitUntil: "networkidle" })
const kept = await page.evaluate(async () => (await fetch("/en/demo/api/file?path=Linear%20Algebra%2FEigenvalues.md")).text())
check(kept.includes("Left behind"), "the change is still there")
await page.goto(`${url}/en/demo/pdf/Computer%20Architecture/Memory%20Hierarchy.pdf`, { waitUntil: "networkidle" })
await page.waitForTimeout(1500)
await page.screenshot({ path: `${out}/en-demo-pdf.png` })
await context.close()

for (const [path, name] of [["/en", "en-dark"], ["/en/demo/", "en-demo-dark"], ["/", "de-dark"]]) {
  const tab = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "en-GB", colorScheme: "dark" })
  await tab.goto(url + path, { waitUntil: "networkidle" })
  await tab.waitForTimeout(900)
  await tab.screenshot({ path: `${out}/${name}.png` })
  await tab.close()
}
const scenes = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: "en-GB", reducedMotion: "reduce" })
await scenes.goto(`${url}/en`, { waitUntil: "networkidle" })
for (const [i, title] of (await scenes.locator(".features h3 button").all()).entries()) {
  await title.click()
  await scenes.waitForTimeout(300)
  await scenes.locator(".features").screenshot({ path: `${out}/en-scene-${i + 1}.png` })
}
await browser.close()
