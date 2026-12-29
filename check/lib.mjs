import { createServer } from "node:http"
import { readFileSync, existsSync } from "node:fs"
import { extname, join } from "node:path"
import * as pw from "playwright-core"

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".jpg": "image/jpeg", ".woff2": "font/woff2" }
export const serve = (dir) =>
  new Promise((go) => {
    const s = createServer((q, r) => {
      const p = join(dir, decodeURIComponent(new URL(q.url, "http://x").pathname).replace(/^\/$/, "/index.html"))
      if (q.url.startsWith("/api/templates")) return r.setHeader("Content-Type", "application/json").end("[]")
      if (!existsSync(p)) return r.writeHead(404).end("{}")
      r.setHeader("Content-Type", MIME[extname(p)] ?? "application/octet-stream").end(readFileSync(p))
    }).listen(0, "127.0.0.1", () => go(`http://127.0.0.1:${s.address().port}/`))
    s.unref()
  })
export const launch = () => pw[process.env.BROWSER ?? "chromium"].launch()
export async function editors(browser) {
  const out = {}
  for (const [name, dir] of [["old", process.env.OLD_DIR], ["new", process.env.NEW_DIR]]) {
    const context = await browser.newContext({ viewport: { width: 1000, height: 900 } })
    const page = await context.newPage()
    await page.goto(await serve(dir))
    await page.waitForSelector("body[data-ready]")
    page.mod = (await page.evaluate(() => window.isMac)) ? "Meta" : "Control"
    out[name] = page
  }
  return out
}
export const state = (p) => p.evaluate(() => window.state())
/** Firefox takes no text from an event that a script has made. */
const real = async (p, text) => {
  await p.evaluate((t) => {
    const el = document.body.appendChild(document.createElement("textarea"))
    el.id = "clip"
    el.value = t
    el.select()
  }, text)
  await p.keyboard.press("ControlOrMeta+c")
  await p.evaluate(() => document.querySelector("#clip").remove())
  await p.locator("main .cm-content, #host .cm-content").first().evaluate((el) => el.focus())
  await p.keyboard.press("ControlOrMeta+v")
}
let turn = Promise.resolve()
export const paste = (p, text, file) => {
  if (process.env.BROWSER !== "firefox" || file) return made(p, text, file)
  return (turn = turn.then(() => real(p, text)))
}
const made = (p, text, file) =>
  p.locator(".cm-content").evaluate((el, [text, file]) => {
    const data = new DataTransfer()
    if (text) data.setData("text/plain", text)
    if (file) data.items.add(new File(["x"], file, { type: "image/png" }))
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }))
  }, [text, file])
/** "a|b" is a cursor, "[a>b]" would clash with links, so a selection is given by two bars. */
export function parse(text) {
  const parts = text.split("|")
  const doc = parts.join("")
  const at = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("").length)
  return { doc, at }
}
export function show({ doc, sel }) {
  let out = doc
  for (const i of [...new Set(sel.flat())].sort((a, b) => b - a)) out = `${out.slice(0, i)}|${out.slice(i)}`
  return JSON.stringify(out)
}
