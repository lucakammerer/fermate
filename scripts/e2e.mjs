import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { chromium } from "playwright-core"

const base = process.env.GYRUS_URL ?? "http://127.0.0.1:4747"
const vault = process.argv[2]
if (!vault) throw new Error("usage: node scripts/e2e.mjs <vault dir>")
const { homedir } = await import("node:os")
const { readdirSync } = await import("node:fs")
const cache = join(homedir(), ".cache/ms-playwright")
const shell = readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-")).sort().pop()
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? join(cache, shell, "chrome-headless-shell-linux64/chrome-headless-shell") })
const page = await browser.newPage()
const errors = []
page.on("pageerror", (e) => errors.push(e.message))
const check = (ok, msg) => {
  if (!ok) throw new Error(`FAIL ${msg}`)
  console.log(`ok   ${msg}`)
}
const reviews = () => readFileSync(join(vault, ".gyrus/reviews.jsonl"), "utf8").trim().split("\n").length

await page.goto(`${base}/review`, { waitUntil: "networkidle" })
const before = reviews()
const q1 = await page.locator(".card-body").first().innerText()
await page.keyboard.press("Space")
await page.waitForSelector("text=Again")
await page.keyboard.press("3")
await page.waitForFunction((q) => document.querySelector(".card-body")?.textContent !== q, q1)
check(reviews() === before + 1, "space + 3 grades a card")
await page.keyboard.press("u")
await page.waitForTimeout(400)
check((await page.locator(".card-body").first().innerText()) === q1, "u brings the card back")
check(readFileSync(join(vault, ".gyrus/reviews.jsonl"), "utf8").includes('"undo"'), "undo is logged")

await page.goto(`${base}/note/Inbox.md`, { waitUntil: "networkidle" })
await page.locator(".cm-task").first().click()
await page.waitForTimeout(1200)
check(readFileSync(join(vault, "Inbox.md"), "utf8").includes("- [x] Ask the tutor"), "clicking a task box checks it on disk")
await page.locator(".cm-content").click()
await page.keyboard.press("Control+End")
await page.keyboard.type("\nTyped in the browser >> it saves")
await page.waitForTimeout(1500)
check(readFileSync(join(vault, "Inbox.md"), "utf8").includes("Typed in the browser >> it saves"), "editor autosaves to disk")

const disk = readFileSync(join(vault, "Inbox.md"), "utf8")
writeFileSync(join(vault, "Inbox.md"), `${disk}- Edited outside the app\n`)
await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent?.includes("Edited outside the app"), null, { timeout: 5000 })
check(true, "external edit appears live")

await page.keyboard.press("Control+k")
await page.keyboard.type("eigen")
await page.waitForSelector("text=03 Eigenvalues")
await page.keyboard.press("Enter")
await page.waitForURL(/Eigenvalues/)
check(true, "cmd+k opens a note")

check(errors.length === 0, `no page errors ${errors.join("; ")}`)
await browser.close()
