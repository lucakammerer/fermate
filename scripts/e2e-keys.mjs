import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { chromium } from "playwright-core"

// Whether keys, lists, links and pictures do in a note what one expects, against the server of `pnpm e2e`:
// CHROME_PATH=<chromium> node scripts/e2e-keys.mjs <vault dir>

const base = process.env.FERMATE_URL ?? "http://127.0.0.1:4747"
const vault = process.argv[2]
if (!vault) throw new Error("usage: node scripts/e2e-keys.mjs <vault dir>")
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const write = (path, text) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true })
  writeFileSync(join(vault, path), text)
}
const read = (path) => readFileSync(join(vault, path), "utf8").split("\n").slice(2).join("\n")
const until = async (ok, ms = 6000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ok()) return true
  return false
}
const href = (path) => `${base}/note/${path.split("/").map(encodeURIComponent).join("/")}`

/** The editor takes no key for the menu in the first 75 ms. */
const menu = async (page) => {
  await page.waitForSelector(".cm-tooltip-autocomplete li")
  await sleep(150)
}
const paste = (page, { text, file }) =>
  page.locator("main .cm-content").evaluate(
    (el, [words, name]) => {
      const { ClipboardEvent, DataTransfer, File } = el.ownerDocument.defaultView
      const clipboardData = new DataTransfer()
      if (words) clipboardData.setData("text/plain", words)
      if (name) clipboardData.items.add(new File(["x"], name, { type: "image/png" }))
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }))
    },
    [text, file],
  )

/** Lets go of dragged words in front of the first line of text. */
const drop = (page, text) =>
  page.locator("main .cm-line").first().evaluate((line, words) => {
    const { DataTransfer, DragEvent } = line.ownerDocument.defaultView
    const dataTransfer = new DataTransfer()
    dataTransfer.setData("text/plain", words)
    const { left, top, height } = line.getBoundingClientRect()
    line.dispatchEvent(new DragEvent("drop", { dataTransfer, clientX: left + 1, clientY: top + height / 2, bubbles: true, cancelable: true }))
  }, text)
/** Presses keys one right after the other on a computer that has no time to read the note in between. */
const pressLate = (page, ...keys) =>
  page.locator("main .cm-content").evaluate((el, presses) => {
    const now = Date.now
    let late = 0
    Date.now = () => now() + (late += 25)
    const { KeyboardEvent } = el.ownerDocument.defaultView
    for (const [key, keyCode] of presses) el.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true }))
  }, keys)
const slowUpload = (page) => page.route("**/api/upload?*", async (r) => (await sleep(1000), await r.fulfill({ json: { path: "Keys/p.png" } })))

write("Keys/Goal.md", "# Goal\n")
write("Keys/A/Same.md", "# Same\n")
write("Keys/B/Same.md", "# Same\n")
for (let i = 1; i <= 60; i++) write(`Keys/Long/Lecture ${i}.md`, `# Lecture ${i}\n`)

/** What it is about, the text with the cursor at `|`, what is done and the text after it. */
const texts = [
  ["the key Home stays behind the bullet", "- one\n- two|", async (p) => (await p.keyboard.press("Home"), await p.keyboard.type("X")), "- one\n- Xtwo"],
  ["the key Delete at the end of an item takes the bullet of the next one along", "- one|\n- [ ] two", (p) => p.keyboard.press("Delete"), "- onetwo"],
  ["Enter in an empty bullet ends the list", "- one|", async (p) => (await p.keyboard.press("Enter"), await p.keyboard.press("Enter"), await p.keyboard.type("X")), "- one\nX"],
  [
    "Enter in an empty bullet ends the list, also on a computer that is too slow to read the note in time",
    "- one|",
    async (p) => (await pressLate(p, ["Enter", 13], ["Enter", 13]), await p.keyboard.type("X")),
    "- one\nX",
  ],
  ["Backspace takes the bullet away there too", "- one|", async (p) => (await pressLate(p, ["Enter", 13], ["Backspace", 8]), await p.keyboard.type("X")), "- one\n  X"],
  ["Enter in an empty task ends the list", "- [ ] one|", async (p) => (await p.keyboard.press("Enter"), await p.keyboard.press("Enter"), await p.keyboard.type("X")), "- [ ] one\nX"],
  ["Enter in an empty bullet of a list in a list goes one level up", "- one\n  - two|", async (p) => (await p.keyboard.press("Enter"), await p.keyboard.press("Enter"), await p.keyboard.type("X")), "- one\n  - two\n- X"],
  ["a list pasted into an empty bullet has one bullet per line", "- one\n  - |", (p) => paste(p, { text: "- a\n  - b\n- c" }), "- one\n  - a\n    - b\n  - c"],
  ["a date pasted into an empty bullet keeps its day", "- |", (p) => paste(p, { text: "24. Dezember: Abgabe" }), "- 24. Dezember: Abgabe"],
  ["a date pasted into an empty task keeps its day", "- [ ] |", (p) => paste(p, { text: "3. Oktober" }), "- [ ] 3. Oktober"],
  ["a date pasted over the words of an item keeps its day", "- old|", async (p) => (await p.keyboard.press("Shift+Home"), await paste(p, { text: "24. Dezember" })), "- 24. Dezember"],
  ["a list dropped elsewhere stays as it is while the cursor is in an empty bullet", "one\n\n- |", (p) => drop(p, "- a\n- b "), "- a\n- b one\n\n- "],
  ["a list pasted into code stays as it is", "```\n- |\n```", (p) => paste(p, { text: "- a\n- b" }), "```\n- - a\n- b\n```"],
  ["a numbered list pasted into an empty bullet stays one list", "- |", (p) => paste(p, { text: "1. a\n2. b\n3. c" }), "1. a\n2. b\n3. c"],
  ["a done task pasted into an empty one stays done", "- [ ] |", (p) => paste(p, { text: "- [x] a\n- [ ] b" }), "- [x] a\n- [ ] b"],
  ["a command of the menu removes only its own words", "go 90 km/h then |", async (p) => (await p.keyboard.type("/h"), await menu(p), await p.keyboard.press("Enter"), await p.keyboard.type("!")), "# go 90 km/h then !"],
  ["after a link was picked the cursor is behind it", "See | it", async (p) => (await p.keyboard.type("[[Goal"), await menu(p), await p.keyboard.press("Enter"), await p.keyboard.type(" for")), "See [[Goal]] for it"],
  ["a link to one of two notes with the same name leads to that one", "See |", async (p) => (await p.keyboard.type("[[Same"), await menu(p), await p.locator(".cm-tooltip-autocomplete li", { hasText: "Keys/B" }).click()), "See [[Keys/B/Same]]"],
  [
    "a picture lands where it was pasted, also if somebody types meanwhile",
    "one| two",
    async (p) => {
      await slowUpload(p)
      await paste(p, { file: "p.png" })
      await p.keyboard.press("Home")
      await p.keyboard.type("ABC ")
      await until(() => read(p.path).includes("p.png"))
      await p.keyboard.type("D ")
    },
    "ABC D one![[p.png]] two",
  ],
  [
    "a picture also lands in its note if another one was opened meanwhile",
    "one| two",
    async (p) => {
      await slowUpload(p)
      await paste(p, { file: "p.png" })
      await p.locator('aside a[title="Keys/Goal.md"]').click()
      await p.waitForURL(/Goal/)
    },
    "one![[p.png]] two",
  ],
]
const failed = []
const say = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`)
  if (!ok) failed.push(what)
}

await Promise.all(
  texts.map(async ([what, text, act, after], i) => {
    const path = `Keys/Text ${i}.md`
    const below = text.slice(text.indexOf("|") + 1).split("\n")
    write(path, `# Text ${i}\n\n${text.replace("|", "")}`)
    await sleep(600)
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage()
    page.path = path
    await page.goto(href(path), { waitUntil: "networkidle" })
    await page.locator("main .cm-content").click()
    await page.keyboard.press("ControlOrMeta+End")
    for (let n = 1; n < below.length; n++) await page.keyboard.press("ArrowUp")
    await page.keyboard.press("End")
    for (let n = 0; n < below[0].length; n++) await page.keyboard.press("ArrowLeft")
    await Promise.resolve(act(page)).catch((e) => console.log(e.message))
    const ok = await until(() => read(path) === after)
    say(ok, ok ? what : `${what}: ${JSON.stringify(read(path))} instead of ${JSON.stringify(after)}`)
    await page.close()
  }),
)

{
  const page = await browser.newPage({ viewport: { width: 1280, height: 700 } })
  await page.goto(base, { waitUntil: "networkidle" })
  await page.keyboard.press("ControlOrMeta+k")
  await page.keyboard.type("Lecture 55")
  await page.locator("#found [aria-selected=true]", { hasText: "Lecture 55" }).waitFor()
  await page.keyboard.press("Enter")
  await page.waitForURL(/Lecture%2055/)
  let places
  const isSeen = async () => {
    places = await page.locator(".tree").evaluate((list) => [list, list.querySelector("[aria-current=page]")].map((el) => el && [el.getBoundingClientRect().top, el.getBoundingClientRect().bottom]))
    const [box, row] = places
    return !!row && row[0] >= box[0] && row[1] <= box[1]
  }
  say(await until(isSeen, 3000), `the sidebar shows the note that is open, also in a long folder ${JSON.stringify(places)}`)

  // A pinned note has two rows, and both are in sight or one of them is.
  const pinned = "Keys/Long/Lecture 55.md"
  await page.evaluate((path) => localStorage.setItem("fermate.pins", JSON.stringify([path])), pinned)
  await page.goto(href("Keys/Long/Lecture 50.md"), { waitUntil: "networkidle" })
  const rows = page.locator(`.tree a[title="${pinned}"]`)
  const moves = async (row) => {
    const top = () => page.locator(".tree").evaluate((list) => list.scrollTop)
    await row.scrollIntoViewIfNeeded()
    const before = await top()
    await row.click()
    await page.waitForURL(/Lecture%2055/)
    await sleep(1000)
    return (await top()) - before
  }
  const inFolder = await moves(rows.last())
  await page.goBack()
  await page.waitForURL(/Lecture%2050/)
  await sleep(1000)
  const moved = [inFolder, await moves(rows.first())]
  say(!moved.some(Boolean), `the sidebar stays where it is when a row in it is clicked ${JSON.stringify(moved)}`)

  await page.goto(base, { waitUntil: "networkidle" })
  await page.context().setOffline(true)
  await page.locator("main a", { hasText: "Study plan" }).click()
  say(await until(() => page.locator("main button", { hasText: "Try again" }).isVisible(), 3000), "the study plan says that there is no connection")
  await page.close()

  // The app at the address of a demo, on the same computer. A service worker would answer in place of this.
  const visitor = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 700 } })).newPage()
  await visitor.route("**/en/demo/**", async (r) => {
    const url = r.request().url().replace("/en/demo", "")
    if (url.endsWith("/api/events")) return r.abort()
    const response = await r.fetch({ url })
    const isPage = response.headers()["content-type"]?.includes("text/html")
    await r.fulfill(isPage ? { response, body: (await response.text()).replace('data-base="/"', 'data-base="/en/demo/"') } : { response })
  })
  await visitor.goto(href(pinned), { waitUntil: "networkidle" })
  await visitor.evaluate((path) => localStorage.setItem("fermate.pins", JSON.stringify([path])), pinned)
  await visitor.goto(`${base}/en/demo/`, { waitUntil: "networkidle" })
  await visitor.locator(".tree").waitFor()
  const own = await visitor.evaluate(() => [document.documentElement.dataset.base, document.querySelectorAll(".tree .lab").length, ...["pins", "recent", "tree"].map((key) => localStorage.getItem(`fermate.${key}/en/demo`))])
  say(JSON.stringify(own) === '["/en/demo/",1,"[]","[]","{}"]', `each demo has its own pins, last notes and folders ${JSON.stringify(own)}`)
  await visitor.goto(base, { waitUntil: "networkidle" })
  say((await visitor.locator(".tree .lab").count()) === 2, "and the app keeps those it had")
  await visitor.close()

  const phone = await (await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true })).newPage()
  phone.setDefaultTimeout(4000)
  await phone.goto(`${base}/review`, { waitUntil: "networkidle" })
  const tapped = await phone
    .locator("button", { hasText: "Show answer" })
    .tap()
    .then(() => phone.locator("button", { hasText: "Good" }).tap({ trial: true }))
    .then(() => true, () => false)
  say(tapped, "on a phone held sideways the card leaves room for its buttons")
}

await browser.close()
if (failed.length) throw new Error(`${failed.length} failed`)
