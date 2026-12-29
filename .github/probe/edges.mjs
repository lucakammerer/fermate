/* eslint-disable */
// Tries the points of an old list in the app of today. Says for each whether it still holds.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { chromium } from "playwright-core"

const [vault, out] = process.argv.slice(2)
const base = "http://127.0.0.1:4747"
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const put = (path, text) => (mkdirSync(dirname(join(vault, path)), { recursive: true }), writeFileSync(join(vault, path), text))
const read = (path) => (existsSync(join(vault, path)) ? readFileSync(join(vault, path), "utf8") : null)
const url = (path) => `${base}/note/${path.split("/").map(encodeURIComponent).join("/")}`
const results = []
async function edge(name, fn, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: "block", ...options })
  context.setDefaultTimeout(4000)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const page = await context.newPage()
  let got
  try {
    got = await fn(page, context)
  } catch (e) {
    got = `ERROR ${e.message.split("\n").slice(0, 3).join(" | ")}`
    await page.screenshot({ path: `${out}/edge-${name}.png` }).catch(() => {})
  }
  results.push(`== ${name}: ${typeof got === "string" ? got : JSON.stringify(got)}`)
  console.log(results.at(-1))
  await context.close()
}
let n = 0
/** Opens a note with this text and puts the cursor at `|`. */
async function write(page, text, keys) {
  const path = `Edges/N${++n}.md`
  const at = text.indexOf("|")
  put(path, `# N${n}\n\n${text.replace("|", "")}`)
  await wait(500)
  await page.goto(url(path), { waitUntil: "networkidle" })
  await page.locator(".cm-content").click()
  await page.keyboard.press("Control+Home")
  const lines = text.slice(0, at).split("\n")
  await page.keyboard.press("Control+End")
  const total = text.replace("|", "").split("\n").length
  for (let i = lines.length; i < total; i++) await page.keyboard.press("ArrowUp")
  await page.keyboard.press("End")
  const line = text.replace("|", "").split("\n")[lines.length - 1]
  for (let i = lines.at(-1).length; i < line.length; i++) await page.keyboard.press("ArrowLeft")
  await keys(page)
  await wait(1500)
  return read(path).split("\n").slice(2).join("\n")
}
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }

await edge("split-bullet", (p) => write(p, "- alpha beta| gamma\n- z", async () => { await p.keyboard.press("Enter"); await p.keyboard.type("next") }))
await edge("enter-parent", (p) => write(p, "- Parts of a cell >>>|\n  - wall\n  - membrane", async () => { await p.keyboard.press("Enter"); await p.keyboard.type("next") }))
await edge("bold", (p) => write(p, "x |", async () => { await p.keyboard.press("Control+b"); await p.keyboard.type("fat"); await p.keyboard.press("Control+b"); await p.keyboard.type(" thin") }))
await edge("italic", (p) => write(p, "x |", async () => { await p.keyboard.press("Control+i"); await p.keyboard.type("fat"); await p.keyboard.press("Control+i"); await p.keyboard.type(" thin") }))
await edge("italic-in-bold", (p) => write(p, "x |", async () => { await p.keyboard.press("Control+b"); await p.keyboard.type("fat"); await p.keyboard.press("Control+i"); await p.keyboard.type("both"); await p.keyboard.press("Control+i"); await p.keyboard.press("Control+b"); await p.keyboard.type(" thin") }))
await edge("link-cursor", (p) => write(p, "x |", async () => { await p.keyboard.type("See [[03 Eig"); await p.waitForSelector(".cm-tooltip-autocomplete li"); await wait(150); await p.keyboard.press("Enter"); await p.keyboard.type(" for the proof.") }))
await edge("link-fast-enter", (p) => write(p, "x |", async () => { await p.keyboard.type("See [[03 Eigenvalues]] for it"); await p.keyboard.press("Enter"); await p.keyboard.type("next") }))
put("Edges/A/Same.md", "# Same\n\na\n"); put("Edges/B/Same.md", "# Same\n\nb\n")
await edge("same-name", async (p) => {
  const all = []
  for (const i of [0, 1]) all.push(await write(p, "x |", async () => { await p.keyboard.type("[[Same"); await p.waitForSelector(".cm-tooltip-autocomplete li"); await wait(150); all.push(await p.locator(".cm-tooltip-autocomplete").innerText()); for (let k = 0; k < i; k++) await p.keyboard.press("ArrowDown"); await p.keyboard.press("Enter"); await p.keyboard.type(" z") }))
  return all
})
await edge("slash-end", (p) => write(p, "x |", async () => { await p.keyboard.type("and /"); await wait(400); await p.keyboard.press("Enter"); await p.keyboard.type("next") }))
await edge("slash-own", (p) => write(p, "x |", async () => { await p.keyboard.type("go 90 km/h then /h"); await p.waitForSelector(".cm-tooltip-autocomplete li"); await wait(150); await p.keyboard.press("Enter"); await p.keyboard.type("!") }))
await edge("multi-mid", (p) => write(p, "- Parts | of it", async () => { await p.keyboard.type("/multi"); await p.waitForSelector(".cm-tooltip-autocomplete li"); await wait(150); await p.keyboard.press("Enter"); await p.keyboard.type("a") }))
await edge("home", (p) => write(p, "- one\n- two|", async () => { await p.keyboard.press("Home"); await p.keyboard.type("X") }))
await edge("home-backspace", (p) => write(p, "- one\n- two|", async () => { await p.keyboard.press("Home"); await p.keyboard.press("Backspace"); await p.keyboard.type("X") }))
await edge("delete-end", (p) => write(p, "- one|\n- two", async () => { await p.keyboard.press("Delete") }))
await edge("empty-nested", (p) => write(p, "- one\n  - two|", async () => { await p.keyboard.press("Enter"); await p.keyboard.press("Enter"); await p.keyboard.type("X") }))
await edge("empty-task", (p) => write(p, "- [ ] one|", async () => { await p.keyboard.press("Enter"); await p.keyboard.press("Enter"); await p.keyboard.type("X") }))
await edge("empty-bullet", (p) => write(p, "- one|", async () => { await p.keyboard.press("Enter"); await p.keyboard.press("Enter"); await p.keyboard.type("X") }))
await edge("empty-quote", (p) => write(p, "> one|", async () => { await p.keyboard.press("Enter"); await p.keyboard.press("Enter"); await p.keyboard.type("X") }))
await edge("paste-list", (p) => write(p, "- z\n- |", async () => { await p.evaluate(() => navigator.clipboard.writeText("- a\n- b")); await p.keyboard.press("Control+v") }))
await edge("paste-html", (p) => write(p, "|", async () => { await p.evaluate(() => navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob(["<p>one <b>two</b></p><ul><li>a</li><li>b</li></ul>"], { type: "text/html" }), "text/plain": new Blob(["one two\n\na\nb"], { type: "text/plain" }) })])); await p.keyboard.press("Control+v") }))
await edge("code-brace", (p) => write(p, "```js\n|\n```", async () => { await p.keyboard.type("if (a) {"); await p.keyboard.press("Enter"); await p.keyboard.type("b()"); await p.keyboard.press("Enter"); await p.keyboard.type("}") }))
await edge("upload-moves", (p) => write(p, "one two|", async () => {
  await p.route("**/api/upload*", async (r) => (await wait(1200), r.continue()))
  await p.evaluate(() => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(9)], "p.png", { type: "image/png" })); document.querySelector(".cm-content").dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true })) })
  await p.keyboard.press("Home"); await p.keyboard.type("ABCDE "); await wait(1500)
}))
await edge("upload-short", (p) => write(p, "one two three|", async () => {
  await p.route("**/api/upload*", async (r) => (await wait(1200), r.continue()))
  await p.evaluate(() => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(9)], "p.png", { type: "image/png" })); document.querySelector(".cm-content").dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true })) })
  await p.keyboard.press("Shift+Home"); await p.keyboard.type("Z"); await wait(1500)
}))
await edge("upload-offline", async (p, c) => {
  let said
  const text = await write(p, "one|", async () => { await c.setOffline(true); await p.evaluate(() => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(9)], "p.png", { type: "image/png" })); document.querySelector(".cm-content").dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true })) }); await wait(500); said = await p.locator(".toast, [role=alert], [role=status]").allInnerTexts() })
  return { text, said }
})
await edge("table-click", (p) => write(p, "a\n\n| one | two |\n| --- | --- |\n| three | four |\n\nend|", async () => { await p.locator(".cm-table td", { hasText: "four" }).click(); await p.keyboard.type("X") }))
await edge("fold-outside", async (p) => {
  put("Edges/Fold.md", "# Fold\n\n- a\n  - b\n  - c\n- d\n"); await wait(500)
  await p.goto(url("Edges/Fold.md"), { waitUntil: "networkidle" })
  await p.locator(".cm-bullet").first().click(); await wait(200)
  const before = await p.locator(".cm-content").innerText()
  put("Edges/Fold.md", "# Fold\n\n- a\n  - b\n  - c\n- d\n- e\n"); await wait(1200)
  return [before, await p.locator(".cm-content").innerText()]
})
await edge("esc-search", async (p) => {
  const text = await write(p, "one|", async () => { await p.keyboard.press("Control+k"); await p.locator("dialog[open] input").waitFor(); await p.keyboard.press("Escape"); await wait(500); await p.keyboard.type("X") })
  return text
})
await edge("new-note-focus", async (p) => {
  await p.goto(base, { waitUntil: "networkidle" }); await p.locator("button", { hasText: "New note" }).first().click()
  await p.locator("dialog[open] input").fill("Edge fresh"); await p.keyboard.press("Enter"); await p.waitForURL(/fresh/); await wait(500); await p.keyboard.type("first words"); await wait(1300)
  return read("Edge fresh.md")
})
await edge("daily-focus", async (p) => {
  await p.goto(base, { waitUntil: "networkidle" }); await p.keyboard.press("Control+k"); await p.keyboard.type("daily"); await p.locator("#found [role=option]", { hasText: "Daily note" }).first().click(); await p.waitForURL(/Daily/); await wait(500); await p.keyboard.type("words of the day"); await wait(1300)
  return new Date().toISOString().slice(0, 10) + " " + read(`Daily/${new Date().toISOString().slice(0, 10)}.md`)
})
await edge("find-bar", async (p) => {
  await write(p, "one two one|", async () => { await p.keyboard.press("Control+f"); await p.waitForSelector(".cm-search") })
  await p.screenshot({ path: `${out}/edge-find.png` })
  return (await p.locator(".cm-search").innerText()).replace(/\n/g, " ")
}, { colorScheme: "dark", locale: "de-DE" })
await edge("titles", async (p) => { await p.goto(url("Linear Algebra/03 Eigenvalues.md"), { waitUntil: "networkidle" }); const a = await p.title(); await p.goto(`${base}/plan`, { waitUntil: "networkidle" }); return [a, await p.title()] })
await edge("case-rename", async (p) => {
  put("Edges/lower.md", "# lower\n\nx\n"); await wait(500); await p.goto(url("Edges/lower.md"), { waitUntil: "networkidle" })
  await p.locator("main .title [contenteditable=plaintext-only]").fill("Lower"); await p.keyboard.press("Enter"); await wait(1200)
  return [read("Edges/Lower.md"), read("Edges/lower.md")]
})
await edge("numeric-sort", async (p) => {
  for (const i of [1, 2, 10]) put(`Edges/Sort/Lecture ${i}.md`, `# Lecture ${i}\n\nx >> y\n`)
  await wait(500); await p.goto(url("Edges/Sort/Lecture 2.md"), { waitUntil: "networkidle" })
  return (await p.locator(".side a", { hasText: "Lecture" }).allInnerTexts()).join()
})
await edge("sidebar-reveal", async (p) => {
  for (let i = 0; i < 60; i++) put(`Edges/Many/M${String(i).padStart(2, "0")}.md`, `# M${i}\n\nx\n`)
  await wait(1200); await p.goto(url("Edges/Many/M55.md"), { waitUntil: "networkidle" }); await wait(500)
  return p.locator(".side a[aria-current]").evaluateAll((all) => all.map((a) => [a.textContent, a.getBoundingClientRect().top, innerHeight]))
})
await edge("linked-twice", async (p) => {
  put("Edges/Goal.md", "# Goal\n\nx\n"); put("Edges/From.md", "# From\n\nsee [[Goal]] and [[Goal]] again\n"); await wait(500)
  await p.goto(url("Edges/Goal.md"), { waitUntil: "networkidle" })
  return (await p.locator(".refs").innerText())
})
await edge("deleted-card", async (p) => {
  put("Edges/Gone.md", "- one >> a ^g-gone01\n- two >> b ^g-gone02\n"); await wait(500)
  await p.goto(`${base}/review?path=${encodeURIComponent("Edges/Gone.md")}`, { waitUntil: "networkidle" })
  const first = await p.locator("main .sheet:not([inert]) h1").innerText(); await p.keyboard.press("Space")
  put("Edges/Gone.md", first === "one" ? "- two >> b ^g-gone02\n" : "- one >> a ^g-gone01\n"); await wait(900)
  const now = await p.locator("main").innerText(); await p.keyboard.press("3"); await wait(900)
  return [first, now, await p.locator("main").innerText()]
})
await edge("reworded-card", async (p) => {
  put("Edges/Word.md", "- one >> a\n- two >> b\n"); await wait(500)
  await p.goto(`${base}/review?path=${encodeURIComponent("Edges/Word.md")}`, { waitUntil: "networkidle" })
  await p.keyboard.press("Space"); put("Edges/Word.md", "- one more >> a\n- two more >> b\n"); await wait(900)
  const now = await p.locator("main").innerText(); await p.keyboard.press("3"); await wait(900)
  return [now, await p.locator("main").innerText(), read("Edges/Word.md")]
})
await edge("undo-other-course", async (p) => {
  put("Edges/C1.md", "- c1a >> a\n- c1b >> b\n"); await wait(400)
  await p.goto(`${base}/review?path=${encodeURIComponent("Edges/C1.md")}`, { waitUntil: "networkidle" })
  await p.keyboard.press("Space"); await p.keyboard.press("3"); await wait(900)
  await p.locator(".study button[aria-label='More']").click(); const items = await p.locator("[role=menuitem]").allInnerTexts()
  await p.locator("[role=menuitem]").filter({ hasText: /Only|All/ }).first().click(); await wait(900); const before = await p.locator("main").innerText()
  await p.keyboard.press("u"); await wait(900)
  return [items, before, await p.locator("main").innerText()]
})
await edge("study-count", async (p) => {
  await p.goto(url("Linear Algebra/03 Eigenvalues.md"), { waitUntil: "networkidle" })
  const b = p.locator(".main > .topbar button[aria-pressed]"); if ((await b.getAttribute("aria-pressed")) === "false") await b.click()
  await wait(400); await p.screenshot({ path: `${out}/edge-cards.png` })
  return (await p.locator("aside, .panel").last().innerText()).slice(0, 700)
})
await edge("wide-note-phone", async (p) => {
  put("Edges/Wide.md", `# Extraordinarily long Eigenvalueproblemlecture title\n\ntext\n\n| ${"wide column | ".repeat(9)}\n| ${"--- | ".repeat(9)}\n| ${"cell of text | ".repeat(9)}\n\n$$\n\\begin{pmatrix} ${"aaaaaa & ".repeat(14)} b \\end{pmatrix}\n$$\n\n\`\`\`\n${"code ".repeat(40)}\n\`\`\`\n\nend\n`); await wait(500)
  await p.goto(url("Edges/Wide.md"), { waitUntil: "networkidle" }); await p.screenshot({ path: `${out}/edge-wide.png`, fullPage: true })
  return p.evaluate(() => [document.documentElement.scrollWidth, innerWidth, document.querySelector(".view").scrollWidth, document.querySelector(".cm-content").scrollWidth])
}, phone)
await edge("wide-card-phone", async (p) => {
  put("Edges/WideCard.md", `- question >>>\n  - $\\begin{pmatrix} ${"aaaaaa & ".repeat(14)} b \\end{pmatrix}$\n  - ${"Donaudampfschifffahrtsgesellschaft".repeat(3)}\n\n## Q >>\n`); await wait(500)
  await p.goto(`${base}/review?path=${encodeURIComponent("Edges/WideCard.md")}`, { waitUntil: "networkidle" }); await p.locator("button", { hasText: "Show answer" }).tap(); await wait(500); await p.screenshot({ path: `${out}/edge-widecard.png` })
  return p.evaluate(() => [document.documentElement.scrollWidth, innerWidth, document.querySelector("main .sheet:not([inert])").scrollWidth, document.querySelector("main .sheet:not([inert])").clientWidth])
}, phone)
await edge("landscape", async (p) => {
  await p.goto(`${base}/review`, { waitUntil: "networkidle" }); await p.locator("button", { hasText: "Show answer" }).tap(); await wait(500); await p.screenshot({ path: `${out}/edge-landscape.png` })
  return (await p.locator("button", { hasText: "Good" }).boundingBox())
}, { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true })
await edge("grades-320", async (p) => {
  await p.goto(`${base}/review`, { waitUntil: "networkidle" }); await p.locator("button", { hasText: "Antwort zeigen" }).tap(); await wait(500); await p.screenshot({ path: `${out}/edge-320.png` })
  return p.locator(".rate button").evaluateAll((all) => all.map((b) => [b.innerText, b.scrollWidth, b.clientWidth, b.getBoundingClientRect().top]))
}, { ...phone, viewport: { width: 320, height: 640 }, locale: "de-DE" })
await edge("folders-phone", async (p) => {
  await p.goto(`${base}/notes`, { waitUntil: "networkidle" }); await p.screenshot({ path: `${out}/edge-notes.png` })
  return (await p.locator("main button").evaluateAll((all) => all.map((b) => b.getAttribute("aria-label") ?? b.innerText))).slice(0, 30)
}, phone)
await edge("card-edit-phone", async (p) => {
  await p.goto(`${base}/review`, { waitUntil: "networkidle" }); await p.locator(".study button[aria-label='More']").tap(); return p.locator("[role=menuitem]").allInnerTexts()
}, phone)
await edge("offline-pages", async (p, c) => {
  await p.goto(`${base}/`, { waitUntil: "networkidle" }); await wait(1500); await c.setOffline(true)
  const all = []
  for (const name of ["Study plan", "Study"]) { await p.locator("a", { hasText: name }).first().click(); await wait(900); all.push((await p.locator("main").innerText()).slice(0, 200)) }
  await c.setOffline(false); await wait(6000); all.push((await p.locator("main").innerText()).slice(0, 200)); return all
})
await edge("reconnect-reads", async (p, c) => {
  put("Edges/Back.md", "# Back\n\none\n"); await wait(400); await p.goto(url("Edges/Back.md"), { waitUntil: "networkidle" })
  const stopped = await p.route("**/api/events", (r) => r.abort())
  await c.setOffline(true); await wait(500); put("Edges/Back.md", "# Back\n\none\ntwo\n"); await wait(500); await p.unroute("**/api/events"); await c.setOffline(false); await wait(7000)
  return p.locator(".cm-content").innerText()
})
await edge("capture-offline", async (p, c) => {
  await p.goto(base, { waitUntil: "networkidle" }); await wait(1000); await c.setOffline(true); await p.keyboard.press("Control+k"); await p.keyboard.type("remember me"); await p.locator("#found [role=option]", { hasText: "Inbox" }).first().click(); await wait(700)
  return { body: await p.locator(".toast, [role=alert], [role=status]").allInnerTexts(), open: await p.locator("dialog[open]").count(), typed: await p.locator("dialog[open] input").inputValue().catch(() => null) }
})
await edge("invalid-name", async (p) => {
  put("Edges/taken.md", "# taken\n"); put("Edges/other.md", "# other\n\nx\n"); await wait(500); await p.goto(url("Edges/other.md"), { waitUntil: "networkidle" })
  const say = []
  for (const name of ["taken", "../x", "a/b"]) { await p.locator("main .title [contenteditable]").first().fill(name); await p.keyboard.press("Enter"); await wait(1200); say.push([name, await p.locator(".toast, [role=alert], [role=status]").allInnerTexts(), p.url()]) }
  return say
}, { locale: "de-DE" })
await edge("many-exams", async (p) => {
  for (let i = 0; i < 9; i++) put(`Course number ${i}/course.md`, `---\ntitle: Course number ${i}\nexam: 2027-01-${10 + i}\n---\n# Course number ${i}\n\n- a${i} >> b\n`)
  await wait(900); await p.goto(base, { waitUntil: "networkidle" }); await p.screenshot({ path: `${out}/edge-exams.png`, fullPage: true }); await p.goto(`${base}/plan`, { waitUntil: "networkidle" }); await p.screenshot({ path: `${out}/edge-plan.png`, fullPage: true }); return "see picture"
})
await edge("retention", async (p) => {
  await p.goto(`${base}/courses?course=Linear%20Algebra`, { waitUntil: "networkidle" }); await p.screenshot({ path: `${out}/edge-course.png` }); return p.locator("main input, main select").evaluateAll((all) => all.map((x) => x.outerHTML.slice(0, 200)))
})
await edge("dark-follows", async (p) => { await p.goto(base, { waitUntil: "networkidle" }); const a = await p.evaluate(() => getComputedStyle(document.body).backgroundColor); await p.emulateMedia({ colorScheme: "dark" }); await wait(400); return [a, await p.evaluate(() => getComputedStyle(document.body).backgroundColor)] })
await edge("bad-formula", async (p) => {
  await write(p, "a $\\frac{$ b\n\nend|", async () => {}); await p.screenshot({ path: `${out}/edge-formula.png` })
  return p.evaluate(() => [...document.querySelectorAll(".katex-error, .cm-content [style*=color]")].map((e) => [e.outerHTML.slice(0, 150), getComputedStyle(e).color]))
}, { colorScheme: "dark" })
await edge("hover-preview", async (p) => {
  put("Edges/Hover.md", "# Hover\n\nsee [[Goal]] here\n"); await wait(500); await p.goto(url("Edges/Hover.md"), { waitUntil: "networkidle" })
  await p.mouse.move(600, 700); const b = await p.locator(".cm-wikilink").boundingBox(); await p.mouse.move(b.x + 5, b.y + 5); await wait(150); const soon = await p.locator(".cm-link-preview").count(); await wait(1500); return [soon, await p.locator(".cm-link-preview").count()]
})
await edge("pdf-form", async (p) => {
  await p.goto(`${base}/pdf/${encodeURIComponent("Rechnerarchitektur/Caches in a Nutshell.pdf").replaceAll("%2F", "/")}`, { waitUntil: "networkidle" }); await p.locator(".textLayer span", { hasText: "LRU evicts" }).click({ clickCount: 3 }); await p.locator("button", { hasText: "Make card" }).click(); await p.keyboard.type("question"); const a = await p.locator("dialog[open]").count(); await p.keyboard.press("Escape"); await wait(500); return [a, await p.locator("dialog[open]").count()]
})
await edge("back-closes-side", async (p) => {
  await p.goto(url("Edges/Hover.md"), { waitUntil: "networkidle" }); await p.locator(".cm-wikilink").click({ modifiers: ["Shift"] }); await wait(600); const a = await p.locator("[data-pane=side]").count(); await p.goBack(); await wait(600); return [a, await p.locator("[data-pane=side]").count(), p.url()]
})
await edge("save-requests", async (p) => {
  const seen = []
  await write(p, "one >> two|", async () => { p.on("request", (r) => seen.push(r.method() + " " + new URL(r.url()).pathname)); await p.keyboard.type("x") })
  return seen
})
await browser.close()
writeFileSync(`${out}/edges.txt`, results.join("\n"))
