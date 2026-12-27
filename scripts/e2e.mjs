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

await page.route("**/api/file", async (route) => {
  const response = await route.fetch()
  await page.waitForTimeout(1200)
  await route.fulfill({ response })
})
await page.keyboard.type("\nTyped before")
await page.waitForTimeout(900)
await page.keyboard.type(" and during a slow save")
await page.waitForTimeout(3500)
await page.unroute("**/api/file")
check((await page.locator("text=This note changed on disk").count()) === 0, "a slow save is not taken for an edit by another program")
check(readFileSync(join(vault, "Inbox.md"), "utf8").includes("Typed before and during a slow save"), "what is typed during a slow save is saved")

// The event of the first save now comes when the next one already waits, and more is typed until that is done.
await page.route("**/api/file", async (route) => {
  await page.waitForTimeout(1200)
  await route.continue()
})
await page.keyboard.type("\nTyped before")
await page.waitForTimeout(900)
await page.keyboard.type(" and during")
await page.waitForTimeout(1600)
await page.keyboard.type(" two slow saves")
await page.waitForTimeout(3500)
await page.unroute("**/api/file")
check((await page.locator("text=This note changed on disk").count()) === 0, "a save is not taken for an edit by another program while the next one runs")
check(readFileSync(join(vault, "Inbox.md"), "utf8").includes("Typed before and during two slow saves"), "what is typed during two slow saves is saved")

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

const read = (p) => readFileSync(join(vault, p), "utf8")
const until = async (fn, ms = 6000) => {
  const end = Date.now() + ms
  while (!fn() && Date.now() < end) await page.waitForTimeout(100)
  return fn()
}
const fresh = async (path) => {
  await page.goto(`${base}/note/${path.split("/").map(encodeURIComponent).join("/")}`, { waitUntil: "networkidle" })
  await page.waitForSelector(".cm-content")
}

// The editor takes no key for the menu in the first 75 ms, so that nobody picks what they have not seen.
const completions = async () => {
  await page.waitForSelector(".cm-tooltip-autocomplete li")
  await page.waitForTimeout(150)
}

await fresh("Linear Algebra/02 Linear Maps.md")
check((await page.locator(".cm-table table").count()) === 1, "markdown tables render")
await page.waitForSelector(".cm-embed-block .card-body li")
check((await page.locator(".cm-embed-block").innerText()).includes("solution set"), "embeds render the linked section")
await page.locator(".cm-wikilink", { hasText: "01 Vector Spaces" }).first().hover()
await page.waitForSelector(".cm-link-preview .card-body")
check((await page.locator(".cm-link-preview").innerText()).includes("Vector Spaces"), "hovering a link shows a preview")
await page.locator(".cm-wikilink", { hasText: "01 Vector Spaces" }).first().click({ modifiers: ["Shift"] })
await page.waitForFunction(() => document.querySelectorAll(".cm-content").length === 2)
check(true, "shift click opens the side pane")
await page.locator("[data-pane=side] button[aria-label='Close']").click()
await page.locator(".cm-wikilink", { hasText: "01 Vector Spaces" }).first().click()
await page.waitForURL(/01%20Vector%20Spaces/)
check(true, "clicking a link opens the note")

await fresh("Inbox.md")
await page.locator(".cm-content").click()
await page.keyboard.press("Control+End")
await page.keyboard.type("\n- Gravity")
await page.keyboard.type(" /flashc")
await completions()
await page.keyboard.press("Enter")
await page.keyboard.type("9.81")
await page.keyboard.type("\n- see ((rank nullity")
await completions()
await page.keyboard.press("Enter")
check(await until(() => read("Inbox.md").includes("- Gravity >> 9.81")), "slash menu inserts a card delimiter")
check(await until(() => /- see \[\[02 Linear Maps#\^g-[a-z0-9]{6}\]\]/.test(read("Inbox.md"))), "(( inserts a block reference")
check(/Rank-nullity theorem .* \^g-[a-z0-9]{6}/.test(read("Linear Algebra/02 Linear Maps.md")), "the referenced block got an id")

await fresh("Linear Algebra/03 Eigenvalues.md")
await page.locator(".cm-line", { hasText: "is diagonalizable" }).first().click()
await page.keyboard.press("Control+.")
await page.waitForSelector(".cm-zoom-crumb")
check((await page.locator(".cm-line", { hasText: "Spectral theorem" }).count()) === 0, "zooming hides everything outside the block")
await page.keyboard.press("Escape")
await page.waitForSelector(".cm-zoom-crumb", { state: "detached" })
check(true, "escape zooms out")

writeFileSync(join(vault, "Windows.md"), "- a\r\n- b\r\n")
await page.waitForTimeout(300)
await fresh("Windows.md")
await page.locator(".cm-content").click()
await page.keyboard.press("Control+End")
await page.keyboard.type("- c")
check(await until(() => read("Windows.md") === "- a\r\n- b\r\n- c"), "typing keeps the line breaks of the other lines")
writeFileSync(join(vault, "Windows.md"), "- a\r\n- new\r\n")
await page.locator(".cm-line", { hasText: "new" }).waitFor()
check(true, "a shorter note with the cursor at its end appears live")

writeFileSync(join(vault, "Conflict.md"), "- a\n")
await page.waitForTimeout(300)
await fresh("Conflict.md")
await page.locator(".cm-content").click()
await page.keyboard.type("mine")
writeFileSync(join(vault, "Conflict.md"), "- theirs\n")
await page.waitForSelector("text=This note changed on disk")
page.once("dialog", (d) => d.accept("Moved"))
await page.locator("main button[aria-label='Rename or move']").click()
await page.waitForTimeout(1000)
check((await page.locator(".cm-content").innerText()).includes("mine") && read("Conflict.md") === "- theirs\n", "a note with a conflict is not renamed, which would lose what was typed")

writeFileSync(join(vault, "Drag.md"), "- a\n- b\n- c\n")
await page.waitForTimeout(300)
await fresh("Drag.md")
const bullets = page.locator(".cm-bullet")
const from = await bullets.nth(0).boundingBox()
const to = await page.locator(".cm-line", { hasText: "c" }).last().boundingBox()
await page.mouse.move(from.x + 3, from.y + 3)
await page.mouse.down()
await page.mouse.move(from.x + 3, to.y + to.height - 2, { steps: 8 })
await page.mouse.up()
check(await until(() => read("Drag.md") === "- b\n- c\n- a\n"), "dragging a bullet moves the block")

writeFileSync(join(vault, "Formulas.md"), "The area is $$\nx\n- y\n$$ here\n\nQ >> A\n\n$$\nz\n$$\n\n- Energy $$E = mc^2 + 0 + 0 + 0$$ of >> mass\n")
await page.waitForTimeout(300)
await fresh("Formulas.md")
check((await page.locator(".cm-math-block").count()) === 3 && (await page.locator(".cm-line", { hasText: "Q >> A" }).count()) === 1, "formulas are drawn and the card between them is not")
check((await page.locator(".cm-bullet").count()) === 1, "a line with a formula has one bullet")
await page.locator(".cm-line", { hasText: "The area is" }).click({ position: { x: 5, y: 5 } })
await page.waitForFunction(() => document.querySelectorAll(".cm-math-block").length === 2)
check((await page.locator(".cm-line", { hasText: "- y" }).count()) === 1, "a formula with the cursor in it is source without bullets")

await page.goto(`${base}/tag/example`, { waitUntil: "networkidle" })
check((await page.locator("main").innerText()).includes("Vector Spaces"), "tag pages list tagged blocks")

await page.keyboard.press("Control+k")
await page.keyboard.type("today")
await page.keyboard.press("Enter")
await page.waitForURL(/Daily\/\d{4}-\d{2}-\d{2}/)
check(true, "today opens the daily note")

page.once("dialog", (d) => d.accept("Daily/Renamed day"))
await page.locator("main button[aria-label='Rename or move']").click()
await page.waitForURL(/Renamed%20day/)
check(true, "renaming moves the note")

check(errors.length === 0, `no page errors ${errors.join("; ")}`)
await browser.close()
