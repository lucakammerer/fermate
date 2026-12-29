import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { createServer as createWebsite } from "node:http"
import { connect, createServer } from "node:net"
import { dirname, join } from "node:path"
import { setTimeout } from "node:timers"
import { URL } from "node:url"
import playwright from "playwright-core"
import { connected, watch } from "./connected.mjs"

const base = process.env.FERMATE_URL ?? "http://127.0.0.1:4747"
const vault = process.argv[2]
if (!vault) throw new Error("usage: node scripts/e2e.mjs <vault dir>")
const engine = process.env.BROWSER || "chromium"
const launch = (name) => playwright[name].launch({ executablePath: name === "chromium" ? process.env.CHROME_PATH : undefined })
// With FERMATE_PASSWORD the browser logs in.
const httpCredentials = process.env.FERMATE_PASSWORD ? { username: "fermate", password: process.env.FERMATE_PASSWORD } : undefined
// In WebKit Playwright cannot hold back a request that a service worker has seen.
const VISITOR = { httpCredentials, serviceWorkers: engine === "webkit" ? "block" : "allow" }
const browser = await launch(engine)
// Playwright cannot make Firefox a phone, but give it the size and the finger of one.
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: engine !== "firefox" }
// High enough for the editor to draw a whole note.
const page = await browser.newPage({ ...VISITOR, viewport: { width: 1280, height: 1200 } })
const errors = []
/** WebKit also reports requests that a page takes back when it is left. */
const keepError = ({ message }) => (engine === "webkit" && message.endsWith("due to access control checks.")) || errors.push(message)
page.on("pageerror", keepError)
const check = (ok, msg) => {
  if (!ok) throw new Error(`FAIL ${msg}`)
  console.log(`ok   ${msg}`)
}
const read = (p) => readFileSync(join(vault, p), "utf8")
const until = async (fn, ms = 6000) => {
  const end = Date.now() + ms
  while (!fn() && Date.now() < end) await page.waitForTimeout(100)
  return fn()
}
/** Fills the only field of the open dialog. */
const answer = async (tab, text) => {
  await tab.locator("dialog[open] input").fill(text)
  await tab.keyboard.press("Enter")
}
const pick = async (tab, item) => {
  await tab.locator(":is(.main > .topbar, .study) button[aria-label='More']:not([inert] *)").click()
  await tab.locator("[role=menuitem]", { hasText: item }).click()
}
/** The title of a note is a line to write in, and its file follows. */
const retitle = async (tab, text) => {
  await tab.locator("main .title [contenteditable=plaintext-only]").fill(text)
  await tab.keyboard.press("Enter")
}
const showCards = async (tab) => {
  const button = tab.locator(".main > .topbar button[aria-pressed]")
  await button.waitFor()
  if ((await button.getAttribute("aria-pressed")) === "false") await button.click()
}
/** The card to answer. The one before it can still be leaving the page. */
const CARD = "main .sheet:not([inert])"
const question = (tab) => tab.locator(`${CARD} h1`).innerText()
const reviews = () => readFileSync(join(vault, ".fermate/reviews.jsonl"), "utf8").trim().split("\n").length

await page.goto(`${base}/review`, { waitUntil: "networkidle" })
const before = reviews()
const q1 = await question(page)
await page.keyboard.press("Space")
await page.waitForSelector("text=Again")
await page.keyboard.press("3")
await page.locator(`${CARD} h1`).filter({ hasNotText: q1 }).waitFor()
await until(() => reviews() > before)
check(reviews() === before + 1, "space + 3 grades a card")
await page.keyboard.press("u")
await page.waitForTimeout(400)
check((await question(page)) === q1, "u brings the card back")
check(readFileSync(join(vault, ".fermate/reviews.jsonl"), "utf8").includes('"undo"'), "undo is logged")

const reviewed = () => readFileSync(join(vault, ".fermate/reviews.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
{
  /** Opens a review of four cards in a note of its own. Returns the page and what was logged since. */
  const deck = async (name, open = page) => {
    const path = `Reviews/${name}.md`
    mkdirSync(join(vault, "Reviews"), { recursive: true })
    writeFileSync(join(vault, path), Array.from({ length: 4 }, (_, i) => `- question ${i} >> answer ${i} ^g-${name}${i}\n`).join(""))
    await page.waitForTimeout(600)
    const start = reviewed().length
    const url = `${base}/review?path=${encodeURIComponent(path)}`
    await open.goto(url, { waitUntil: "networkidle" })
    return { url, logged: () => reviewed().slice(start) }
  }
  const give = async (tab, key) => {
    await tab.keyboard.press("Space")
    await tab.waitForSelector("button:has-text('Again')")
    await tab.keyboard.press(key)
  }
  const pause = () => page.waitForTimeout(900)

  const slow = await deck("slow")
  await page.route("**/api/grade", async (r) => (await page.waitForTimeout(500), await r.continue()))
  await give(page, "3")
  await page.waitForTimeout(100)
  await page.keyboard.press("3")
  await page.waitForTimeout(1500)
  await page.unroute("**/api/grade")
  check(slow.logged().length === 1, "a second press on a slow network grades nothing")

  const lost = await deck("lost")
  await page.route("**/api/grade", async (r) => (await r.fetch(), await r.abort()), { times: 1 })
  await give(page, "3")
  await pause()
  check(await page.locator("[role=alert]").isVisible(), "a lost answer is reported")
  await page.keyboard.press("3")
  await pause()
  check(lost.logged().length === 1 && (await question(page)) === "question 1", "grading again after a lost answer counts once")

  const other = await browser.newPage(VISITOR)
  const twice = await deck("twice")
  await other.goto(twice.url, { waitUntil: "networkidle" })
  await give(page, "3")
  await pause()
  check((await question(other)) === "question 1", "a card graded in one tab leaves the other")

  const stale = await deck("stale")
  await other.route("**/api/events", (r) => r.abort())
  await other.goto(stale.url, { waitUntil: "networkidle" })
  await give(page, "3")
  await pause()
  await give(other, "1")
  await pause()
  check(stale.logged().map((r) => r.rating).join() === "3", "a tab that missed it cannot grade the card again")
  check((await question(other)) === "question 1", "and goes on with the next card")
  await other.close()

  const old = await deck("old")
  await give(page, "3")
  await pause()
  await page.goto(old.url, { waitUntil: "networkidle" })
  await page.keyboard.press("u")
  await pause()
  check(old.logged().length === 1, "u leaves the reviews from before the page was opened")

  const course = await deck("course")
  await give(page, "3")
  await pause()
  await pick(page, "Only Linear Algebra")
  await pause()
  await page.keyboard.press("u")
  await pause()
  check(course.logged().length === 1, "u leaves the reviews of the course before")

  const focus = await deck("focus")
  await page.keyboard.press("Space")
  await page.locator("button", { hasText: "Again" }).focus()
  await page.keyboard.press("Enter")
  await pause()
  check(focus.logged().map((r) => r.rating).join() === "1", "enter on a focused grade gives that grade")
  await page.goto(base, { waitUntil: "networkidle" })
  await page.locator(".side a", { hasText: "Study" }).first().click()
  await page.waitForSelector(".card-body")
  await page.keyboard.press("Enter")
  await pause()
  check((await page.locator("button", { hasText: "Again" }).count()) === 1, "enter shows the answer after a click on a link")

  const help = await deck("help")
  await page.keyboard.press("?")
  await page.waitForSelector("dialog[open]")
  await page.keyboard.press("Space")
  await page.keyboard.press("Space")
  await pause()
  check(!help.logged().length, "keys do not grade behind the list of shortcuts")
  await page.keyboard.press("Escape")

  const back = await deck("back")
  await give(page, "1")
  await pause()
  const top = page.locator("main .study header")
  check((await top.innerText()).includes("0 of 4"), "a forgotten card comes back before it is done")
  await page.keyboard.press("e")
  await page.waitForURL(/note\/Reviews/)
  await page.goBack()
  await page.waitForSelector(".card-body")
  await pause()
  check((await top.innerText()).includes("0 of 4"), "going back from the note of a card goes on where the review was")
  for (const name of ["one", "two", "three", "one again"]) {
    await give(page, "4")
    await page.waitForTimeout(name === "one again" ? 900 : 700)
  }
  check(back.logged().length === 5 && (await page.locator("main .btn:not(.alt, .bare)", { hasText: "Close" }).count()) === 1, "after the last card one button leads back")

  // Cards without an id get one with their first answer.
  writeFileSync(join(vault, "Reviews/New.md"), Array.from({ length: 6 }, (_, i) => `- new ${i} >> card ${i}\n`).join(""))
  await page.waitForTimeout(600)
  await page.goto(`${base}/review`, { waitUntil: "networkidle" })
  const left = async () => {
    const [done, total] = (await top.innerText()).match(/\d+/g).map(Number)
    return { total, left: total - done, sidebar: Number(await page.locator(".side a[href$='/review'] small").innerText()) }
  }
  const first = await left()
  for (const key of ["3", "1", "3", "3", "2", "4"]) {
    await give(page, key)
    await pause()
    const now = await left()
    check(now.total === first.total && now.left === now.sidebar, `learning and the sidebar agree on what is left (${now.left} of ${now.total})`)
  }

  mkdirSync(join(vault, "Reviews"), { recursive: true })
  writeFileSync(join(vault, "Reviews/dot.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><circle cx="4" cy="4" r="4"/></svg>')
  writeFileSync(join(vault, "Reviews/Picture.md"), "- circle [[Inbox]] >> ![[dot.svg]] ^g-pic001\n")
  await page.waitForTimeout(600)
  await page.goto(`${base}/review?path=Reviews%2FPicture.md`, { waitUntil: "networkidle" })
  await page.keyboard.press("Space")
  check(await page.waitForFunction(() => document.querySelector(".ans img")?.naturalWidth > 0), "a card shows its picture")
  await page.locator(".sheet a", { hasText: "Inbox" }).click()
  await page.waitForURL(/note\/Inbox/)
  await page.goBack()
  await page.waitForSelector("main .sheet")
  check(true, "a link on a card opens its note, and back leads to the review")

  const touch = await browser.newPage({ ...VISITOR, ...PHONE })
  const tap = await deck("tap", touch)
  const at = await touch.locator("button", { hasText: "Show answer" }).boundingBox()
  await touch.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2)
  await touch.waitForTimeout(80)
  await touch.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2)
  await pause()
  check(!tap.logged().length && (await touch.locator("button", { hasText: "Again" }).count()) === 1, "a double tap shows the answer and grades nothing")
  await touch.close()
}

await page.goto(`${base}/note/Inbox.md`, { waitUntil: "networkidle" })
await page.locator(".cm-task").first().click()
await page.waitForTimeout(1200)
check(readFileSync(join(vault, "Inbox.md"), "utf8").includes("- [x] Ask the tutor"), "clicking a task box checks it on disk")
await page.locator(".cm-content").click()
await page.keyboard.press("ControlOrMeta+End")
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

await page.route("**/api/file", async (route) => (await route.fetch(), await route.abort()), { times: 1 })
await page.keyboard.type("\nTyped before the connection broke")
await page.waitForTimeout(2000)
await page.keyboard.press("ControlOrMeta+s")
await page.waitForTimeout(500)
check((await page.locator("text=This note changed on disk").count()) === 0, "a save whose answer got lost is not taken for an edit by another program")

const disk = readFileSync(join(vault, "Inbox.md"), "utf8")
writeFileSync(join(vault, "Inbox.md"), `${disk}- Edited outside the app\n`)
await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent?.includes("Edited outside the app"), null, { timeout: 5000 })
check(true, "external edit appears live")

await page.keyboard.press("ControlOrMeta+k")
await page.keyboard.type("eigen")
await page.locator("#found [aria-selected=true]", { hasText: "Eigenvalues" }).waitFor()
await page.keyboard.press("Enter")
await page.waitForURL(/Eigenvalues/)
check(true, "cmd+k opens a note")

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

await fresh("Linear Algebra/03 Eigenvalues.md")
const scroll = () => page.locator("main").evaluate((el) => el.scrollTop)
await page.locator("main").evaluate((el) => (el.scrollTop = 200))
const place = await scroll()
await page.locator(".side a", { hasText: "Linear Maps" }).click()
await page.waitForURL(/02%20Linear%20Maps/)
await page.waitForTimeout(600)
const top = await scroll()
await page.goBack()
await page.waitForTimeout(900)
check(place > 0 && top === 0 && (await scroll()) === place, "a link starts at the top, and back leads to where the page was")
await page.reload({ waitUntil: "networkidle" })
check((await scroll()) === place, "also after a reload")

await fresh("Inbox.md")
await page.locator(".cm-content").focus()
await page.keyboard.press("ControlOrMeta+End")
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
await page.keyboard.press("ControlOrMeta+.")
await page.waitForSelector(".cm-zoom-crumb")
check((await page.locator(".cm-line", { hasText: "Spectral theorem" }).count()) === 0, "zooming hides everything outside the block")
await page.keyboard.press("Escape")
await page.waitForSelector(".cm-zoom-crumb", { state: "detached" })
check(true, "escape zooms out")

writeFileSync(join(vault, "Windows.md"), "- a\r\n- b\r\n")
await page.waitForTimeout(300)
await fresh("Windows.md")
await page.locator(".cm-content").click()
await page.keyboard.press("ControlOrMeta+End")
await page.keyboard.type("- c")
check(await until(() => read("Windows.md") === "- a\r\n- b\r\n- c"), "typing keeps the line breaks of the other lines")
writeFileSync(join(vault, "Windows.md"), "- a\r\n- new\r\n")
await page.locator(".cm-line", { hasText: "new" }).waitFor()
check(true, "a shorter note with the cursor at its end appears live")

writeFileSync(join(vault, "Ids.md"), "- cell >> power ^g-aaaaaa\n- b >> c ^g-bbbbbb\n")
await page.waitForTimeout(300)
await fresh("Ids.md")
await page.locator(".cm-line", { hasText: "cell" }).click()
await page.keyboard.press("End")
await page.keyboard.type("house")
await page.keyboard.press("Enter")
await page.keyboard.type("new")
check(await until(() => read("Ids.md") === "- cell >> powerhouse ^g-aaaaaa\n- new\n- b >> c ^g-bbbbbb\n"), "a card keeps its id when it is typed on")
check(!(await page.locator(".cm-content").innerText()).includes("^g-"), "ids are not shown")

{
  // A paper with two columns whose lines are not level.
  const printer = engine === "chromium" ? browser : await launch("chromium")
  const paper = await printer.newPage()
  const column = (name, left, top) => `<div style="position:absolute;width:260px;left:${left}px;top:${top}px">${Array.from({ length: 9 }, (_, i) => `<div>${name}${i + 1} alpha beta gamma end${name}${i + 1}</div>`).join("")}</div>`
  await paper.setContent(`<body style="font:16px/19.2px Times">${column("L", 40, 60)}${column("R", 340, 69.6)}`)
  writeFileSync(join(vault, "Columns.pdf"), await paper.pdf({ width: "680px", height: "400px" }))
  await (printer === browser ? paper : printer).close()
  await page.goto(`${base}/pdf/Columns.pdf`, { waitUntil: "networkidle" })
  const wrong = []
  for (const name of ["L3", "R3"]) {
    const { x, y, width, height } = await page.locator("main .textLayer span", { hasText: `${name} alpha` }).boundingBox()
    for (const at of [0.15, 0.5, 0.85])
      for (const past of [-1, 20]) {
        await page.mouse.move(x + 1, y + height * at)
        await page.mouse.down()
        await page.mouse.move(x + width + past, y + height * at, { steps: 8 })
        await page.mouse.up()
        const got = await page.evaluate(() => window.getSelection().toString())
        if (got !== `${name} alpha beta gamma end${name}`) wrong.push([name, at, past, got])
      }
  }
  await page.mouse.click(5 + (await page.locator("main .textLayer").first().boundingBox()).x, 5 + (await page.locator("main .textLayer").first().boundingBox()).y)
  check(!wrong.length && !(await page.evaluate(() => window.getSelection().toString())), `the mouse marks a line of one column and a click beside it ends that ${JSON.stringify(wrong)}`)
}

writeFileSync(join(vault, "Rechnerarchitektur/Marks.md"), "# Marks\n")
await page.waitForTimeout(300)
await fresh("Rechnerarchitektur/Marks.md")
await pick(page, "PDF beside")
await page.locator("[data-pane=side] .textLayer span", { hasText: "LRU evicts" }).click({ clickCount: 3 })
await page.locator("[data-pane=side] button", { hasText: "Add to the note" }).click()
check(await until(() => /^- LRU evicts .* \[\[Caches in a Nutshell\.pdf#page=2\]\] \^g-/m.test(read("Rechnerarchitektur/Marks.md"))), "what is marked in a PDF goes into the note next to it")
await page.locator("main .cm-line", { hasText: "LRU evicts" }).waitFor()
{
  const lines = page.locator("[data-pane=side] .textLayer span")
  /** Drags the mouse over a line, `out` pixels further than its ends. */
  const drag = async (text, out, steps) => {
    const line = lines.filter({ hasText: text }).first()
    await line.scrollIntoViewIfNeeded()
    const r = await line.boundingBox()
    const y = r.y + r.height / 2
    await page.mouse.move(r.x - out, y)
    await page.mouse.down()
    await page.mouse.move(r.x + r.width + out, y + 2, { steps })
    await page.mouse.up()
    return page.evaluate(() => window.getSelection().toString())
  }
  await lines.filter({ hasText: "temporal locality" }).waitFor()
  const marked = []
  for (const text of ["A cache keeps recently used memory blocks close to the CPU.", "With 64 byte blocks the offset has 6 bits.", "AMAT = hit time + miss rate x miss penalty"]) for (const [out, steps] of [[1, 9], [15, 1]]) if ((await drag(text, out, steps)) !== text) marked.push(text)
  check(!marked.length, `the mouse marks a line of a PDF and nothing else, also beside its words ${marked.join(" ")}`)
  await page.keyboard.press("Escape")
}

// From here with the keyboard only.
const focused = (selector) => page.evaluate((x) => !!document.activeElement?.matches(x), selector)
const tabTo = async (selector, most) => {
  for (let i = 1; i <= most; i++) {
    await page.keyboard.press("Tab")
    if (await focused(selector)) return i
  }
  return Infinity
}
await page.goto(base, { waitUntil: "networkidle" })
await page.keyboard.press("ControlOrMeta+k")
await page.keyboard.type("Marks")
await page.locator("#found [aria-selected=true]", { hasText: "Marks" }).waitFor()
await page.keyboard.press("Enter")
await page.waitForSelector("main .cm-content")
await page.waitForTimeout(300)
check(await focused("main, main *"), "after the search the focus is in the page")
await page.locator(".topbar button[aria-label='More']").focus()
await page.keyboard.press("Enter")
await page.waitForSelector("[role=menuitem]")
for (let i = 0; i < 9 && !(await page.evaluate(() => document.activeElement.textContent.includes("PDF beside"))); i++) await page.keyboard.press("ArrowDown")
await page.keyboard.press("Enter")
await page.locator("[data-pane=side] .textLayer span", { hasText: "temporal locality" }).waitFor()
check((await tabTo("[data-pane=side] .pdf-text", 4)) <= 4, "the text of the PDF beside it takes the focus")
const chosen = () => page.evaluate(() => window.getSelection().toString().trim())
for (let i = 0; i < 9 && !(await chosen()).includes("temporal locality"); i++) await page.keyboard.press("ArrowDown")
await page.keyboard.press("Shift+ArrowDown")
check(/^It exploits temporal[^]*used next\.$/.test(await chosen()), "arrow keys mark lines of a PDF")
await page.keyboard.press("Shift+ArrowUp")
await page.keyboard.press("ArrowRight")
await page.keyboard.press("Enter")
// The event for the last line can come this late.
await page.locator("[data-pane=side] .view").evaluate((el) => void el.dispatchEvent(new (el.ownerDocument.defaultView.Event)("scroll")))
await page.keyboard.press("Tab")
await page.keyboard.press("Enter")
await page.waitForSelector("dialog[open] textarea")
await page.keyboard.type("What does it exploit?")
await page.keyboard.press("ControlOrMeta+Enter")
check(await until(() => /^- What does it exploit\? >> exploits temporal .* \^g-/m.test(read("Rechnerarchitektur/Marks.md"))), "a card is made of a PDF with the keyboard")
await page.locator("[role=status] .toast", { hasText: "Marks" }).waitFor()
await page.waitForTimeout(300)
check(await focused(".pdf-text"), "and the focus is back in the PDF")
check((await page.evaluate(() => window.CSS.highlights.get("kept").size)) >= 2, "what was kept is coloured in the PDF")

writeFileSync(join(vault, "Written.md"), "# Written\n\n- one\n- ")
await page.waitForTimeout(300)
await fresh("Written.md")
await showCards(page)
await page.locator("main button", { hasText: "Write a card" }).click()
await page.keyboard.type("What is it?")
await page.keyboard.press("Tab")
await page.keyboard.type("a card")
check(await until(() => read("Written.md") === "# Written\n\n- one\n- What is it? >> a card"), "a new card takes the empty bullet, and tab goes from its question to its answer")
// The change of the card is still on its way when the review starts.
await page.route("**/api/file", async (r) => (await page.waitForTimeout(r.request().method() === "PUT" ? 900 : 0), await r.continue()))
const study = page.locator("main a", { hasText: "Study this card" })
await study.waitFor()
await page.mouse.move(5, 5)
await page.locator("main .cm-content").press("Tab")
// A pointer on the link asks for the cards ahead, and the answer is there before the click.
const asked = page.waitForResponse((r) => r.url().includes("/api/due?"))
await study.hover()
await (await asked).finished()
await study.click()
await page.waitForSelector("main .sheet .card-body")
await page.keyboard.press("Space")
await page.keyboard.press("4")
await page.locator("main .btn", { hasText: "Close" }).waitFor()
check((await page.locator("main [role=alert]").count()) === 0 && /\n {2}- What is it\? >> a card \^g-\w+$/.test(read("Written.md").trimEnd()), "a card can be learned right after it was changed")
await page.unroute("**/api/file")
await page.goBack()
await page.waitForSelector("main .cm-content")
const failed = []
const onAnswer = (r) => r.status() >= 400 && failed.push(r.url())
page.on("response", onAnswer)
await pick(page, "Delete")
check(await until(() => !existsSync(join(vault, "Written.md"))), "a note is deleted")
await page.waitForTimeout(1500)
check(!failed.length, `and nothing asks for it any more ${failed.join(" ")}`)
page.off("response", onAnswer)
await page.locator("[role=status] button", { hasText: "Undo" }).click()
check(await until(() => existsSync(join(vault, "Written.md")) && read("Written.md").includes(">> a card")), "undo brings a deleted note back")

writeFileSync(join(vault, "Conflict.md"), "- a\n")
await page.waitForTimeout(300)
await fresh("Conflict.md")
await page.locator(".cm-content").click()
await page.keyboard.type("mine")
writeFileSync(join(vault, "Conflict.md"), "- theirs\n")
await page.waitForSelector("text=This note changed on disk")
check((await page.locator("main .title [contenteditable=false]").count()) === 1, "a note with a conflict keeps its title")
await pick(page, "Move")
await page.locator("dialog[open] select").selectOption("Daily")
await page.locator("dialog[open] button", { hasText: "Move" }).click()
await page.waitForTimeout(1000)
check((await page.locator(".cm-content").innerText()).includes("mine") && read("Conflict.md") === "- theirs\n", "and is not moved, which would lose what was typed")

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
check((await page.locator(".cm-math-block").count()) === 3 && (await page.locator(".cm-line.cm-card", { hasText: /^Q→A/ }).count()) === 1, "formulas are drawn and the card between them is not")
check((await page.locator(".cm-bullet").count()) === 1, "a line with a formula has one bullet")
await page.locator(".cm-line", { hasText: "The area is" }).click({ position: { x: 5, y: 5 } })
await page.waitForFunction(() => document.querySelectorAll(".cm-math-block").length === 2)
check((await page.locator(".cm-line", { hasText: "- y" }).count()) === 1, "a formula with the cursor in it is source without bullets")

/** A tab of its own with a new note, and the cursor at the end of the line "start". */
const typingIn = async (path, { text = "# Note\n\nstart\n", context } = {}) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true })
  writeFileSync(join(vault, path), text)
  await page.waitForFunction(async ([url, p]) => (await (await fetch(url)).json()).some((f) => f.path === p), [`${base}/api/files`, path])
  const tab = await (context ?? (await browser.newContext(VISITOR))).newPage()
  tab.on("pageerror", keepError)
  await watch(tab)
  await tab.goto(`${base}/note/${path.split("/").map(encodeURIComponent).join("/")}`, { waitUntil: "networkidle" })
  await connected(tab)
  await tab.locator("main .cm-line").first().click()
  await tab.keyboard.press("ControlOrMeta+End")
  await tab.locator("main .cm-line", { hasText: "start" }).first().click()
  await tab.keyboard.press("End")
  return tab
}
const has = (path, text) => existsSync(join(vault, path)) && read(path).includes(text)
const openInbox = async (tab) => {
  await tab.locator("aside a", { hasText: /^Inbox$/ }).first().click()
  await tab.waitForURL(/Inbox/)
}
const slowSaves = (tab) =>
  tab.route("**/api/file", async (r) => {
    if (r.request().method() === "PUT") await tab.waitForTimeout(1500)
    await r.continue()
  })

let tab = await typingIn("Saves/Offline.md")
await tab.context().setOffline(true)
await tab.keyboard.type(" OFFLINE")
await openInbox(tab)
await tab.locator("main [role=alert] a[title='Saves/Offline.md']").waitFor()
await tab.context().setOffline(false)
check(await until(() => has("Saves/Offline.md", "start OFFLINE"), 9000), "text typed offline is saved later, also after its note was left")

tab = await typingIn("Saves/Reconnect.md", { text: `# Long\n\n${"line\n\n".repeat(80)}start\n` })
await tab.context().setOffline(true)
await tab.keyboard.type(" OFFLINE")
await tab.waitForSelector("main [role=alert]")
const alertBox = await tab.locator("main [role=alert]").boundingBox()
check(alertBox.y >= 0 && alertBox.y < 200, "a note that is not saved says so in view of the cursor")
await tab.context().setOffline(false)
check(await until(() => has("Saves/Reconnect.md", "start OFFLINE"), 9000), "text typed offline is saved without another key")

tab = await typingIn("Saves/Reload.md")
await tab.keyboard.type(" RELOADED")
await tab.reload()
check(await until(() => has("Saves/Reload.md", "start RELOADED")), "a reload right after typing keeps the words")
tab = await typingIn("Saves/Closed.md")
await tab.keyboard.type(" CLOSED")
await tab.close({ runBeforeUnload: true })
check(await until(() => has("Saves/Closed.md", "start CLOSED")), "closing the tab right after typing keeps the words")

// The last key before a note is left, in its text and in its title, on every way that leads out of it.
tab = await typingIn("Leaving.md", { text: "# Note\n\n[[Inbox]]\n\nstart\n" })
for (const [way, leave] of Object.entries({
  "a link": () => tab.locator("main .cm-wikilink").click(),
  forward: () => tab.goForward(),
  studying: () => tab.locator(".side a[href$='/review']").click(),
  "the search": async () => {
    await tab.keyboard.press("ControlOrMeta+k")
    await tab.keyboard.type("Vector Spaces")
    await tab.locator("#found [aria-selected=true]", { hasText: "Vector Spaces" }).waitFor()
    await tab.keyboard.press("Enter")
  },
  "a reload": () => tab.reload(),
  closing: () => tab.close({ runBeforeUnload: true }),
}))
  for (const part of ["text", "title"]) {
    const word = `${way} ${part}`
    if (part === "title") await tab.locator("main .title [contenteditable]").fill("Note")
    else {
      await tab.locator("main .cm-line", { hasText: "start" }).click()
      await tab.keyboard.press("End")
    }
    await tab.keyboard.type(` ${word}`)
    await leave()
    if (way !== "a reload" && way !== "closing") {
      await tab.waitForURL((url) => !url.href.endsWith("/Leaving.md"))
      await tab.goBack()
    }
    check(await until(() => new RegExp(part === "title" ? `^# Note ${word}$` : `^start.* ${word}$`, "m").test(read("Leaving.md"))), `the last word in the ${part} is not lost by ${way}`)
    if (way === "closing") tab = part === "text" ? await typingIn("Leaving.md", { text: read("Leaving.md") }) : await typingIn("Untitled.md", { text: "start\n" })
    else {
      await tab.locator("main .cm-line", { hasText: "start" }).waitFor()
      await connected(tab)
    }
  }
// The app has looked at the new file when this is over. A look that is under way at the end can hold the name back.
await tab.waitForTimeout(800)
await tab.locator("main .title [contenteditable]").click()
await tab.keyboard.press("End")
await tab.keyboard.type(" no more")
await tab.reload()
await tab.waitForURL(/Untitled%20no%20more/)
check(existsSync(join(vault, "Untitled no more.md")), "a title typed right before a reload renames the file, and the page follows")
await tab.locator("main .title [contenteditable]").click()
await tab.keyboard.press("End")
await tab.keyboard.type(" at all")
const later = tab.context()
await tab.close({ runBeforeUnload: true })
tab = await later.newPage()
await tab.goto(base)
check(await until(() => existsSync(join(vault, "Untitled no more at all.md"))), "one typed before the tab closed renames it the next time")

tab = await typingIn("Saves/Kept.md")
await tab.context().setOffline(true)
await tab.keyboard.type(" KEPT")
await tab.waitForTimeout(1200)
await Promise.all([tab.waitForEvent("close"), tab.close({ runBeforeUnload: true })])
const keptBy = tab.context()
await keptBy.setOffline(false)
tab = await keptBy.newPage()
await tab.goto(base)
check(await until(() => has("Saves/Kept.md", "start KEPT")), "a tab closed offline leaves its text for the next one")

tab = await typingIn("Saves/Two tabs.md")
await tab.route("**/api/file", (r) => (r.request().method() === "PUT" ? r.abort() : r.continue()))
await tab.keyboard.type(" FIRST")
await tab.waitForSelector("main [role=alert]")
const second = await tab.context().newPage()
await second.goto(`${base}/note/Saves/Two%20tabs.md`)
await second.waitForSelector("main .cm-content")
await second.waitForTimeout(1000)
check(!(await second.locator("main .cm-content").innerText()).includes("FIRST") && !has("Saves/Two tabs.md", "FIRST"), "a second tab leaves the unsaved text of an open one alone")
await tab.unroute("**/api/file")
check(await until(() => has("Saves/Two tabs.md", "start FIRST"), 9000), "the first tab saves its text itself")

tab = await typingIn("Saves/Slow.md")
await slowSaves(tab)
await tab.keyboard.type(" one")
await tab.waitForTimeout(900)
await tab.keyboard.type(" two")
await tab.waitForTimeout(900)
await tab.keyboard.type(" three")
await openInbox(tab)
check(await until(() => has("Saves/Slow.md", "start one two three")), "typing during a slow save is saved, also after its note was left")

tab = await typingIn("Saves/Conflict.md")
await tab.keyboard.type(" MINE")
writeFileSync(join(vault, "Saves/Conflict.md"), "# Note\n\nstart\nTHEIRS\n")
await tab.waitForSelector("text=Keep mine")
await openInbox(tab)
await tab.locator("main [role=alert] a[title='Saves/Conflict.md']").click()
await tab.locator("main button", { hasText: "Keep mine" }).waitFor()
check((await tab.locator("main .cm-content").innerText()).includes("start MINE") && has("Saves/Conflict.md", "THEIRS"), "leaving a note in conflict keeps both versions")
await tab.locator("main button", { hasText: "Load theirs" }).click()
check(await tab.waitForFunction(() => document.querySelector(".cm-content").innerText.includes("THEIRS")), "their version can be loaded")

const renameOutside = (from, to) => page.evaluate(([url, body]) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body }), [`${base}/api/rename`, JSON.stringify({ from, to })])
tab = await typingIn("Saves/Moved.md")
await tab.keyboard.type(" one")
await renameOutside("Saves/Moved.md", "Saves/Moved elsewhere")
await tab.waitForURL(/Moved%20elsewhere/)
await tab.waitForSelector(".cm-content")
await tab.keyboard.type(" two")
check(await until(() => has("Saves/Moved elsewhere.md", "start one two")), "typing goes on in a note that another tab renames")

tab = await typingIn("Saves folder/Open.md")
await tab.keyboard.type(" TYPED")
const folder = tab.locator(".side .item", { hasText: "Saves folder" }).first()
await folder.hover()
await folder.locator("button[aria-haspopup=menu]").click()
await tab.locator("[role=menuitem]", { hasText: "Rename" }).click()
await answer(tab, "Saves folder new")
await tab.waitForURL(/Saves%20folder%20new/)
check(await until(() => has("Saves folder new/Open.md", "start TYPED")), "renaming the folder of a note right after typing keeps the words")

tab = await typingIn("Dragged.md")
// Both ends are on the screen, a scroll would end the drag.
await tab.setViewportSize({ width: 1280, height: 1400 })
await tab.keyboard.type(" TYPED")
await tab.locator(".side a[title='Dragged.md']").dragTo(tab.locator("aside button[aria-expanded]", { hasText: /^Daily$/ }))
await tab.waitForURL(/Daily\/Dragged/)
check(await until(() => has("Daily/Dragged.md", "start TYPED")), "moving a note right after typing keeps the words")

tab = await typingIn("Saves/Panes.md", { text: "# Panes\n\n[[Panes]] link\n\nstart\n\nend\n" })
await tab.locator("main .cm-wikilink").first().click({ modifiers: ["Shift"] })
await tab.waitForSelector("[data-pane=side] .cm-content")
await tab.locator("main .cm-line", { hasText: "start" }).click()
await tab.keyboard.press("End")
await tab.keyboard.type(" LEFT")
await tab.locator("[data-pane=side] .cm-line", { hasText: "end" }).click()
await tab.keyboard.press("End")
await tab.keyboard.type(" RIGHT")
await tab.locator("[data-pane=side] button[aria-label='Close']").click()
check(await until(() => has("Saves/Panes.md", "start LEFT\n\nend RIGHT")), "a note in both panes keeps what is typed in both")

tab = await typingIn("Saves/Outside.md")
await tab.keyboard.type(" mine")
check(await until(() => has("Saves/Outside.md", "start mine")), "a note is saved while it is open")
writeFileSync(join(vault, "Saves/Outside.md"), "# Note\n\nABOVE\nstart mine\nBELOW\n")
await tab.waitForFunction(() => document.querySelector(".cm-content").innerText.includes("BELOW"))
await tab.keyboard.type(" too")
check(await until(() => has("Saves/Outside.md", "ABOVE\nstart mine too\nBELOW")), "the cursor stays in its line when another program writes")
await tab.keyboard.press("ControlOrMeta+z")
await tab.keyboard.press("ControlOrMeta+z")
check(await until(() => has("Saves/Outside.md", "ABOVE\nstart\nBELOW")), "undo takes back only what was typed here")
for (const c of browser.contexts()) if (c !== page.context()) await c.close()

writeFileSync(join(vault, "README.md"), "# Top\n")
writeFileSync(join(vault, "C# basics.md"), "# C\n")
writeFileSync(join(vault, "Linear Algebra/README.md"), "# Folder\n")
writeFileSync(join(vault, "Linear Algebra/Links.md"), "# Links\n- [up](README.md) and [[C# basics]]\n")
await page.waitForTimeout(600)
await fresh("Linear Algebra/Links.md")
await page.locator(".cm-mdlink").first().click()
await page.waitForURL(/Linear%20Algebra\/README\.md/)
check(true, "clicking a markdown link opens the file next to the note")
await fresh("Linear Algebra/Links.md")
await page.locator(".cm-wikilink", { hasText: "C" }).first().click()
await page.waitForURL(/C%23%20basics/)
check(!existsSync(join(vault, "C.md")), "clicking a link to a name with a # makes no new note")

await page.goto(`${base}/courses?course=Linear%20Algebra&exam`, { waitUntil: "networkidle" })
const courseFile = () => read("Linear Algebra/course.md")
check(await page.evaluate(() => document.activeElement?.type === "date"), "the settings of a course start at its exam")
// The WebKit of Playwright does not go to the month and the year by itself, also in a plain field.
for (const [i, part] of (engine === "webkit" ? ["03", "02", "2031"] : ["03022031"]).entries()) {
  if (i) await page.keyboard.press("ArrowRight")
  await page.keyboard.type(part, { delay: 60 })
}
await page.keyboard.press("Tab")
check(await until(() => /exam: .?2031-0[23]-0[23]/.test(courseFile())), "the date of an exam can be typed")
await page.locator("main select").selectOption("95")
check(await until(() => /retention: 0\.95/.test(courseFile())), "how much to remember is saved")
await page.locator("main [role=switch]").click()
check(await until(() => /exam_mode: false/.test(courseFile())), "exam mode can be turned off")
const atExam = () => page.waitForFunction(() => window.location.href.endsWith("/courses?course=Linear%20Algebra&exam") && document.activeElement?.type === "date")
await page.goto(`${base}/note/Linear%20Algebra/course.md`, { waitUntil: "networkidle" })
await pick(page, "Exam and settings")
await atExam()
await page.goto(base, { waitUntil: "networkidle" })
await page.keyboard.press("ControlOrMeta+k")
await page.keyboard.type("exam date")
await page.locator("#found [aria-selected=true]", { hasText: "Exam: " }).waitFor()
await page.locator("#found [role=option]", { hasText: "Exam: Linear Algebra" }).click()
await atExam()
check(true, "the exam is reached from the note of the course and the search")

await page.goto(`${base}/note/Linear%20Algebra/course.md`, { waitUntil: "networkidle" })
await pick(page, "Properties")
await page.locator("dialog[open] input").first().fill("LA, Weber: A")
await page.keyboard.press("Enter")
check(await until(() => /^aliases: \[LA, "Weber: A"\]$/m.test(courseFile()) && /^title: Linear Algebra$/m.test(courseFile())), "properties are fields with words, and only what was changed is written")
const odd = "---\ntitle: Foo: Bar\ntags: [a, b]\n---\n# Odd\n"
writeFileSync(join(vault, "Odd.md"), odd)
await page.goto(`${base}/note/Odd.md`, { waitUntil: "networkidle" })
await pick(page, "Properties")
await page.locator("dialog[open] input").nth(1).fill("c")
await page.keyboard.press("Enter")
await page.locator("dialog[open] [role=alert]").waitFor()
await page.keyboard.press("Escape")
await page.waitForTimeout(1500)
check(readFileSync(join(vault, "Odd.md"), "utf8") === odd, "properties that cannot be read are not written over")
await page.goto(`${base}/plan`, { waitUntil: "networkidle" })
check((await page.locator("main .day").count()) > 1 && (await page.locator("main").innerText()).includes("last 7 days"), "the study plan shows the next days and what was done")

writeFileSync(join(vault, "Loose.md"), "- without a course >> in the plan too\n- second >> card\n")
await page.waitForTimeout(600)
await page.goto(base, { waitUntil: "networkidle" })
const count = async (selector) => (await page.locator(selector).first().innerText()).match(/\d+/g).reduce((sum, n) => sum + Number(n), 0)
const today = await count("main .hero strong")
await page.goto(`${base}/plan`, { waitUntil: "networkidle" })
check(today > 0 && (await count("main .day > .m")) === today, `the study plan has the same cards for today as the start page (${today})`)

await page.goto(base, { waitUntil: "networkidle" })
await page.locator(".side a[title='Linear Algebra/course.md']").focus()
await page.keyboard.press("Enter")
await page.waitForURL(/courses/)
// The focus follows the address one frame later.
await page.waitForFunction(() => document.activeElement?.closest("main"))
check((await tabTo("main a, main button", 1)) === 1, "after a link of the sidebar the keyboard goes on in the page")

writeFileSync(join(vault, "Tex.md"), "- Determinant of a 2x2 matrix of numbers >> $\\det \\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix} = ad - bc + 0 + 0 + 0 + 0 + 0$\n")
await page.waitForTimeout(600)
for (const word of ["begin", "determinant"]) {
  await page.goto(`${base}/search?q=${word}`, { waitUntil: "networkidle" })
  const hit = await page.locator("main .hit", { hasText: "2x2" }).last().innerText()
  check(!/[\\$<]/.test(hit), `a hit shows no code of a formula (${hit.trim()})`)
}

await page.goto(`${base}/search`, { waitUntil: "networkidle" })
await page.keyboard.type("cache")
await page.locator("main .lines .hit").first().waitFor()
check(page.url().endsWith("?q=cache"), "the search page finds while typing")
await page.keyboard.press("ControlOrMeta+a")
await page.keyboard.type("xyzzy")
await page.locator("main .btn", { hasText: "New note “xyzzy”" }).waitFor()
check(true, "a search without hits offers a new note")

const tall = page.viewportSize()
await page.setViewportSize({ width: 1280, height: 640 })
const folded = page.locator(".side .fold[aria-expanded=false]")
for (let n = await folded.count(); n > 0; n--) await folded.first().click()
await page.locator(".tree").evaluate((el) => (el.scrollTop = el.scrollHeight))
const inView = (selector) => page.locator(selector).evaluate((el) => el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().bottom <= window.innerHeight)
check((await page.locator(".tree").evaluate((el) => el.scrollTop > 0)) && (await inView(".side .search")) && (await inView(".side .nav[aria-haspopup=dialog]")), "search and settings stay when the notes are scrolled")
await page.setViewportSize(tall)

const opener = page.locator(".topbar button[aria-label='New note']")
await opener.focus()
await page.keyboard.press("Enter")
await page.waitForSelector("dialog[open]")
for (let i = 0; i < 9; i++) await page.keyboard.press(i < 5 ? "Tab" : "Shift+Tab")
check(await page.evaluate(() => !!document.activeElement.closest("dialog[open]")), "tab stays inside a dialog")
await page.keyboard.press("Escape")
check((await page.locator("dialog[open]").count()) === 0 && (await opener.evaluate((el) => el === document.activeElement)), "escape closes it and gives the focus back")

await page.goto(`${base}/tag/example`, { waitUntil: "networkidle" })
check((await page.locator("main").innerText()).includes("Vector Spaces"), "tag pages list tagged blocks")

await page.keyboard.press("ControlOrMeta+k")
await page.keyboard.type("daily note")
await page.locator("#found [aria-selected=true]", { hasText: "Daily note" }).waitFor()
await page.keyboard.press("Enter")
await page.waitForURL(/Daily\/\d{4}-\d{2}-\d{2}/)
check(true, "today opens the daily note")

await retitle(page, "Renamed day")
await page.waitForURL(/Daily\/Renamed%20day/)
check(read("Daily/Renamed day.md").includes("# Renamed day"), "a new title renames the file of the note")

const website = createWebsite((_, res) => res.setHeader("Content-Type", "text/html").end("<!doctype html>"))
await new Promise((resolve) => website.listen(0, "127.0.0.1", resolve))
const other = await browser.newPage(VISITOR)
await other.goto(`http://127.0.0.1:${website.address().port}`)
const files = () => readdirSync(vault, { recursive: true }).filter((path) => !path.startsWith(".fermate")).join("\n")
const [filesBefore, reviewsBefore] = [files(), reviews()]
const attacks = ["undo", "daily", "upload?name=attack.txt"].map((path) => `${base}/api/${path}`)
await other.evaluate((urls) => Promise.allSettled(urls.map((url) => fetch(url, { method: "POST", mode: "no-cors", credentials: "include", body: "attack" }))), attacks)
check(files() === filesBefore && reviews() === reviewsBefore, "another website cannot change the vault")
await other.close()
website.close()

// These pages reach the server through a port of their own, so that it can stop for them. Like many proxies
// it is a little slow and gives up a request when the browser does.
const connections = new Set()
const proxy = createServer((client) => {
  const server = connect(Number(new URL(base).port), new URL(base).hostname)
  client.on("data", (data) => setTimeout(() => server.write(data), 100))
  server.pipe(client)
  for (const [from, to] of [[client, server], [server, client]]) {
    connections.add(from)
    from.on("error", () => {}).on("close", () => (connections.delete(from), to.destroy()))
  }
})
const start = (port) => new Promise((resolve) => proxy.listen(port, "127.0.0.1", resolve))
await start(0)
const { port } = proxy.address()
const stop = () => {
  proxy.close()
  for (const c of connections) c.destroy()
}
const visitor = await browser.newContext(VISITOR)
const visit = async (path) => {
  const tab = await visitor.newPage()
  // Once its events connect, a page saves at once what is typed by then, and the rest after that.
  await tab.goto(`http://127.0.0.1:${port}${new URL(base).pathname.replace(/\/$/, "")}/note/${path.split("/").map(encodeURIComponent).join("/")}`, { waitUntil: "networkidle" })
  await tab.waitForSelector(".cm-content")
  return tab
}
const typeInto = async (tab, text) => {
  await tab.locator(".cm-content").click()
  await tab.keyboard.press("ControlOrMeta+End")
  await tab.keyboard.type(text)
}
const closeTab = (tab) => Promise.all([tab.waitForEvent("close"), tab.close({ runBeforeUnload: true })])
const conflicts = (tab) => tab.locator("text=This note changed on disk").count()

for (const stops of [false, true]) {
  const when = stops ? " while the server is stopped" : ""
  const folder = stops ? "Stopped" : "Running"
  mkdirSync(join(vault, folder))
  for (const name of ["Conflict", "Closed", "Renamed", "Folder"]) writeFileSync(join(vault, folder, `${name}.md`), "- a\n")
  await page.waitForTimeout(500)

  let tab = await visit(`${folder}/Conflict.md`)
  await typeInto(tab, "- mine")
  writeFileSync(join(vault, folder, "Conflict.md"), "- theirs\n")
  await tab.waitForSelector("text=This note changed on disk")
  if (stops) stop()
  await tab.locator("aside a[href$='/review']").click()
  await tab.waitForSelector(".cm-content", { state: "detached" })
  await tab.waitForTimeout(300)
  if (stops) await start(port)
  await tab.close()
  tab = await visit(`${folder}/Conflict.md`)
  await tab.waitForSelector("text=This note changed on disk")
  check((await tab.locator(".cm-content").innerText()).includes("mine") && read(`${folder}/Conflict.md`) === "- theirs\n", `what a conflict kept from being saved is offered again after a click on Review${when}`)
  await tab.locator("text=Keep mine").click()
  check(await until(() => read(`${folder}/Conflict.md`) === "- a\n- mine"), `and can still be kept${when}`)
  await typeInto(tab, " again")
  writeFileSync(join(vault, folder, "Conflict.md"), "- theirs\n")
  await tab.waitForSelector("text=This note changed on disk")
  await tab.waitForTimeout(1000)
  await tab.locator("text=Load theirs").click()
  await closeTab(tab)
  tab = await visit(`${folder}/Conflict.md`)
  await tab.waitForTimeout(500)
  check((await conflicts(tab)) === 0 && (await tab.locator(".cm-content").innerText()).includes("theirs"), `what was given up in a conflict is not offered again${when}`)

  // The browser has room for the first draft, but not for the next one.
  await tab.route("**/api/file", (route) => route.abort(), { times: 1 })
  await typeInto(tab, "x")
  await tab.waitForSelector("[role=alert]")
  await tab.evaluate(() => {
    for (let size = 5_000_000; size >= 1; size = Math.floor(size / 2))
      try {
        localStorage.setItem(`full${size}`, "x".repeat(size))
      } catch {
        // Half of it may still fit.
      }
  })
  await tab.keyboard.type("y".repeat(100))
  check(await until(() => read(`${folder}/Conflict.md`).endsWith("y")), `a full browser does not keep a note from being saved${when}`)
  await tab.waitForTimeout(500)
  await tab.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("full")).forEach((k) => localStorage.removeItem(k)))
  await tab.close()
  writeFileSync(join(vault, folder, "Conflict.md"), "- others\n")
  await page.waitForTimeout(500)
  tab = await visit(`${folder}/Conflict.md`)
  await tab.waitForTimeout(500)
  check((await conflicts(tab)) === 0, `and leaves no old draft behind${when}`)
  await tab.close()

  tab = await visit(`${folder}/Closed.md`)
  await typeInto(tab, "- last words")
  if (stops) stop()
  await closeTab(tab)
  if (stops) {
    await start(port)
    check(read(`${folder}/Closed.md`) === "- a\n", "nothing is saved while the server is stopped")
    tab = await visit(`${folder}/Closed.md`)
  }
  check(await until(() => read(`${folder}/Closed.md`) === "- a\n- last words"), `what is typed right before the tab closes is saved${when && ", at the latest when the note is opened again"}`)
  if (stops) {
    check((await conflicts(tab)) === 0, "a note that nobody else changed has no conflict")
    await typeInto(tab, " and more")
    stop()
    tab.on("dialog", (d) => d.accept())
    await pick(tab, "Delete")
    await tab.locator("dialog[open]", { hasText: "That did not work" }).waitFor()
    check(true, "a note that cannot be deleted says so")
    await closeTab(tab)
    await start(port)
    tab = await visit(`${folder}/Closed.md`)
    check(await until(() => read(`${folder}/Closed.md`) === "- a\n- last words and more"), "and keeps what was typed")
    await tab.close()
  }

  for (const [kind, name, url, to] of [["note", "Renamed", "**/api/rename", `${folder}/New`], ["folder", "Folder", "**/api/rename-folder", `${folder} new`]]) {
    tab = await visit(`${folder}/${name}.md`)
    await tab.route(url, async (route) => {
      await tab.waitForTimeout(500)
      if (stops) stop()
      await route.continue()
    })
    tab.on("dialog", (d) => d.accept())
    if (kind === "note") await retitle(tab, "New")
    else {
      await tab.locator(".side button[aria-expanded]", { hasText: folder }).first().click({ button: "right" })
      await tab.locator("[role=menuitem]", { hasText: "Rename" }).click()
      await answer(tab, to)
    }
    await typeInto(tab, "- typed meanwhile")
    // A title that was typed is given to the file by the next page.
    const place = kind === "note" ? `${to}.md` : stops ? `${folder}/${name}.md` : `${to}/${name}.md`
    if (stops) {
      await tab.waitForTimeout(1500)
      await closeTab(tab)
      await start(port)
      tab = await visit(`${folder}/${name}.md`)
    }
    await tab.waitForURL(`**/${place.split("/").map(encodeURIComponent).join("/")}`)
    check(await until(() => existsSync(join(vault, place)) && read(place) === "- a\n- typed meanwhile"), `what is typed while a ${kind} is renamed is saved${when && ", at the latest when the note is opened again"}`)
    check((await conflicts(tab)) === 0, "and has no conflict")
    await tab.close()
  }
}

{
  writeFileSync(join(vault, "Two tabs.md"), "- a\n")
  await page.waitForTimeout(500)
  const first = await visit("Two tabs.md")
  await typeInto(first, "- mine")
  writeFileSync(join(vault, "Two tabs.md"), "- theirs\n")
  await first.waitForSelector("text=This note changed on disk")
  const second = await visit("Two tabs.md")
  check((await conflicts(second)) === 0 && (await second.locator("main .cm-content").innerText()).includes("theirs"), "another tab shows the note on the disk")
  await second.locator("main .cm-content").click()
  await second.keyboard.press("ControlOrMeta+a")
  await second.keyboard.type("- a\nmine")
  check(await until(() => read("Two tabs.md").trim() === "- a\n- mine"), "and can save the text of the first one")
  await first.waitForTimeout(1500)
  check((await conflicts(first)) === 0, "then the conflict is gone in the first one")
  await second.close()
  await first.close()
}
await visitor.close()
stop()

// Somebody with a phone and a finger, from the first note to the study plan.
{
  const phone = await browser.newContext({ ...VISITOR, ...PHONE })
  const tab = await phone.newPage()
  tab.on("pageerror", keepError)
  const wide = async () => (await tab.evaluate(() => [document.documentElement, ...document.querySelectorAll("main")].some((e) => e.offsetParent !== null && e.scrollWidth > e.clientWidth))) || !(await tab.evaluate(() => document.documentElement.scrollWidth <= 390))
  const small = () => tab.evaluate(() =>
    [...document.querySelectorAll(".topbar .btn, .dock > *, main .btn, main .entry, main .rate button, dialog[open] button, dialog[open] a")]
      .filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5)
      .map((e) => e.outerHTML.slice(0, 80)),
  )
  /** Buttons whose words touch their edges. */
  const tight = () => tab.evaluate(() =>
    [...document.querySelectorAll("main .btn:not(.bare)")].filter((e) => e.offsetParent && parseFloat(window.getComputedStyle(e).paddingLeft) < 8).map((e) => e.outerHTML.slice(0, 80)),
  )
  const fits = async (view) => {
    await tab.waitForTimeout(350)
    const found = [...(await small()), ...(await tight())]
    check(!(await wide()) && !found.length, `${view} fits a phone and a finger ${found.join(" ")}`)
  }
  const go = async (text) => {
    await tab.locator(".dock a", { hasText: "Notes" }).tap()
    await tab.locator("main .entry", { hasText: text }).tap()
  }
  await tab.goto(base, { waitUntil: "networkidle" })
  await fits("Today")
  await tab.locator(".topbar button[aria-label='New note']").tap()
  await fits("the question for a name")
  await answer(tab, "Phone lecture")
  await tab.waitForSelector("main .cm-content")
  await tab.keyboard.type("What is it? >> A phone")
  check(await until(() => has("Phone lecture.md", "What is it? >> A phone")), "a card is written on the phone")
  await fits("a note")
  await showCards(tab)
  await fits("a note and its cards")
  await tab.locator("main a, main button", { hasText: "Study this card" }).tap()
  await tab.locator("main button", { hasText: "Show answer" }).tap()
  await tab.waitForTimeout(500)
  await fits("learning")
  await tab.locator("main button", { hasText: "Easy" }).tap()
  await tab.locator("main .btn", { hasText: "Close" }).tap()
  await tab.waitForURL(/note\/Phone%20lecture/)
  check(true, "and learned")
  await tab.locator(".dock button", { hasText: "Search" }).tap()
  await tab.locator("dialog[open] input").fill("new course")
  await tab.locator("#found [role=option]", { hasText: "New course" }).first().tap()
  await answer(tab, "Phone course")
  await tab.waitForURL(/courses/)
  await tab.locator("main input[type=date]").fill("2031-02-03")
  check(await until(() => has("Phone course/course.md", "2031-02-03")), "a new course asks for its exam at once")
  await fits("a course")
  await go("Study plan")
  await fits("the study plan")
  await tab.locator(".topbar button[aria-label=Settings]").tap()
  await tab.locator("dialog[open] button", { hasText: "Dark" }).tap()
  await tab.waitForFunction(() => document.documentElement.dataset.theme === "dark")
  const bars = await tab.locator("meta[name=theme-color]").evaluateAll((all) => all.map((x) => x.content))
  check(new Set(bars).size === 1, `the theme can be chosen, and the bar of the browser follows ${bars.join(" ")}`)
  await fits("the settings")
  await tab.goto(`${base}/search?q=cache`, { waitUntil: "networkidle" })
  await fits("the search")
  await tab.goto(`${base}/note/Linear%20Algebra/02%20Linear%20Maps.md`, { waitUntil: "networkidle" })
  await fits("a note with a table")
  await tab.setViewportSize({ width: 320, height: 640 })
  const above = await tab.locator(".topbar .path a:visible").evaluate((a) => a.getBoundingClientRect().width)
  check(above >= 60, `the smallest phone says which course a note is in (${above} px)`)
  await tab.setViewportSize(PHONE.viewport)
  await tab.locator(".topbar button[aria-label='More']").tap()
  await fits("its menu")
  await tab.keyboard.press("Escape")
  await tab.locator("main .title [contenteditable]").tap()
  await retitle(tab, "Maps")
  check(await until(() => existsSync(join(vault, "Linear Algebra/02 Maps.md"))), "a note can be renamed with a finger")
  await phone.close()
}

// Nothing is there yet: every page says what to do first, with one main button.
{
  const nothing = await browser.newPage({ ...VISITOR, serviceWorkers: "block" })
  nothing.on("pageerror", keepError)
  const none = { total: 0, new: 0, due: 0, queue: 0, newToday: 0, reviewsToday: 0, streak: 0, retention: null, heatmap: [], forecast: [], courses: [] }
  for (const [url, json] of [["files", []], ["courses", []], ["tags", []], ["due*", []], ["stats", none], ["plan", { courses: [], days: [] }]]) await nothing.route(`**/api/${url}`, (r) => r.fulfill({ json }))
  // The page comes with its first data.
  await nothing.route("**/*", async (r) => {
    if (r.request().resourceType() !== "document") return r.fallback()
    const response = await r.fetch()
    await r.fulfill({ response, body: (await response.text()).replace(/<script type="application\/json" id="start">.*?<\/script>/s, "") })
  })
  for (const [path, button] of [["/", "New note"], ["/review", "New note"], ["/plan", "New course"], ["/courses", "New course"], ["/notes", "New note"]]) {
    await nothing.goto(base + path, { waitUntil: "networkidle" })
    const main = await nothing.locator("main .btn:not(.alt, .bare)").allInnerTexts()
    check(main.join() === button, `an empty vault starts with "${button}" on ${path}`)
  }
  await nothing.close()
}
for (const path of ["/", "/review", "/plan", "/courses", "/courses?course=Linear%20Algebra", "/notes", "/note/Inbox.md", "/tag/example", "/search?q=cache"]) {
  await page.goto(base + path, { waitUntil: "networkidle" })
  const n = await page.locator("main .btn:not(.alt, .bare)").count()
  check(n <= 1, `${path} has at most one main button`)
}

// The first picture is the finished page: nothing moves and no word is added after it. The Rust server does not put the data into the page yet.
if (await page.locator("#start").count()) {
  const start = await browser.newContext({ ...VISITOR, viewport: { width: 1280, height: 900 }, serviceWorkers: "block" })
  await start.addInitScript((isFirefox) => {
    window.moved = 0
    new window.PerformanceObserver((all) => all.getEntries().forEach((e) => (window.moved += e.value))).observe({ type: "layout-shift", buffered: true })
    // In its first frame Firefox leaves the path out of `innerText`, although it is in the page.
    window.words = () => (isFirefox ? document.getElementById("root")?.textContent : document.body.innerText)
    const look = () => {
      window.first = window.words()
      // It also does not know `blocking="render"` and shows the empty ground before the app is there.
      if (isFirefox && !window.first) window.requestAnimationFrame(look)
    }
    window.requestAnimationFrame(look)
  }, engine === "firefox")
  for (const path of ["/", "/review", "/plan", "/courses?course=Linear%20Algebra", "/notes", "/note/Inbox.md", "/search?q=cache"]) {
    const tab = await start.newPage()
    await tab.goto(base + path, { waitUntil: "networkidle" })
    await tab.waitForTimeout(500)
    const { moved, first, last } = await tab.evaluate(() => ({ moved: window.moved, first: window.first, last: window.words() }))
    check(moved < 0.002 && first === last, `the first picture of ${path} is complete ${moved || ""} ${first === last ? "" : JSON.stringify([first, last])}`)
    await tab.close()
  }
  await start.close()
}

// The website, whose scenes arrive after somebody has begun to write. Its files come from the disk, as this server only has the app.
const written = Promise.withResolvers()
const site = await browser.newPage({ viewport: { width: 1280, height: 340 }, locale: "de-DE" })
site.on("pageerror", keepError)
await site.route("http://localhost/**", async (route) => {
  const { pathname } = new URL(route.request().url())
  if (pathname === "/demo/") return route.fulfill({ body: "" })
  if (pathname.includes("scenes-")) await written.promise
  await route.fulfill({ path: join("apps/web/dist/site", pathname === "/" ? "index.html" : pathname) })
})
await site.goto("http://localhost/", { waitUntil: "commit" })
await site.locator("#try").fill("Rang >> Dimension des Bildes")
written.resolve()
await site.locator(".features h3 button").first().waitFor()
await site.waitForTimeout(1500)
check((await site.locator("#try, #cards dt").allInnerTexts()).join() === "Rang >> Dimension des Bildes,Rang", "scenes that arrive late keep what a visitor wrote")
await site.locator(".features h3 button").last().click()
await site.locator("#folder:not(.before)").waitFor()
check(true, "a scene also plays in a low window")
await site.close()

// A note can come from somebody else.
{
  const other = await browser.newPage(VISITOR)
  writeFileSync(join(vault, "Target.md"), "mine\n")
  writeFileSync(join(vault, "Foreign table.md"), "| a |\n| --- |\n| <meta http-equiv=\"refresh\" content=\"0;url=/plan\"> |\n")
  writeFileSync(join(vault, "Foreign card.md"), `- <form method="post" action="/api/append" enctype="text/plain"><button name='{"path":"Target.md","markdown":"' value='theirs"}'>Open</button></form> >> answer\n`)
  await page.waitForTimeout(600)
  await other.goto(`${base}/note/Foreign%20table.md`, { waitUntil: "networkidle" })
  await other.waitForTimeout(1500)
  const shown = new URL(other.url()).pathname
  await other.goto(`${base}/review?path=${encodeURIComponent("Foreign card.md")}`, { waitUntil: "networkidle" })
  const button = other.locator(`${CARD} form button`)
  if (await button.count()) await button.click()
  await other.waitForTimeout(1500)
  const isKept = read("Target.md") === "mine\n"
  await other.close()
  check(shown === "/note/Foreign%20table.md" && isKept, `HTML in a note neither leaves the page nor changes other notes ${JSON.stringify({ shown, isKept })}`)
}

check(errors.length === 0, `no page errors ${errors.join("; ")}`)
await browser.close()
