/** Random lines with code in them, shown like hits of the search and notes in a real browser. */
import { createRequire } from "node:module"
import { join } from "node:path"
import { chromium } from "playwright-core"

const { build } = createRequire(join(process.cwd(), "packages/cli/package.json"))("esbuild")
const { outputFiles } = await build({ stdin: { contents: 'export { renderHit, renderNote, renderInline, renderMarkdown } from "./render"', resolveDir: "apps/web/src/lib", loader: "ts" }, bundle: true, format: "iife", globalName: "R", write: false, define: { "import.meta.env.BASE_URL": '"/"', "import.meta.env": "{}" } })
const browser = await chromium.launch()
const page = await browser.newPage()
await page.route("**/*", (r) => (r.request().url() === "http://app.example/" ? r.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }) : r.fulfill({ status: 404, body: "" })))
await page.goto("http://app.example/")
await page.addScriptTag({ content: outputFiles[0].text })
const result = await page.evaluate(async (count) => {
  window.hits = 0
  window.alert = () => window.hits++
  let s = 1
  const next = () => ((s ^= s << 13), (s >>>= 0), (s ^= s >>> 17), (s ^= s << 5), (s >>>= 0), s / 4294967296)
  const pick = (l) => l[Math.floor(next() * l.length)]
  let n = 0
  const PIECES = ["[[[", "[[[", "]]]", "]]]", "[[[w]]]", "[[", "]]", "[", "]", "](", ")", "![", "![[", "|", "<", ">", "</", "/>", "<b>", "</b>", "<img src=x onerror=alert(1)>", "<img src=", " onerror=alert(1) ", "onmouseover=alert(1)", "<svg onload=alert(1)>", "<script>alert(1)</script>", "<iframe srcdoc='<script>alert(1)</script>'>", "<kbd>", "</kbd>", "<pre>", "</pre>", "<code>", "<a href=", "javascript:alert(1)", "java", "script:", "JaVaScRiPt:alert(1)", "data:text/html,<script>alert(1)</script>", "&#106;avascript:alert(1)", "&lt;", "&gt;", "&quot;", "&amp;", "&#x22;", "\"", "'", "`", "``", "=", " ", " ", "\t", "\n", "$", "$$", "$x$", "$\\text{<img src=x onerror=alert(1)>}$", "$\\href{javascript:alert(1)}{x}$", "\\", "\\]", "*", "**", "_", "==", "~~", "{{", "}}", "{{c1::", "::", " >> ", "https://example.com/", "www.example.com", "a@example.com", "\ue000", "\ue001", "\ue002", "\ue003", "\ue0000\ue001", "0", "1", "\u2026", "title=", " \"t\"", " 't'", "<!--", "-->", "%EE%80%82", "#", "|a|", "/", "x", "\u0000"]
  const kinds = {}
  const add = (kind, example) => {
    const k = (kinds[kind] ??= { n: 0, examples: [] })
    k.n++
    if (example) (k.examples.push(example), k.examples.sort((a, b) => JSON.stringify(a).length - JSON.stringify(b).length), (k.examples.length = Math.min(k.examples.length, 5)))
  }
  const box = document.createElement("div")
  document.body.append(box)
  const bad = (el) => {
    // The app sets the colour of a formula that is wrong.
    if (el.classList.contains("katex-error")) return [...el.attributes].some((a) => !/^(class|title|style)$/.test(a.name)) || !/^color: ?#[0-9a-f]+;?$/i.test(el.getAttribute("style") ?? "color:#0")
    if (el.closest(".katex")) return /^(script|iframe|object|embed)$/.test(el.localName) || [...el.attributes].some((a) => /^on/i.test(a.name) || /^\s*javascript:/i.test(a.value))
    if (/^(script|iframe|object|embed|svg|math|form|style|base|meta|link|template|input|button|textarea|select|frame)$/.test(el.localName) && !(el.localName === "input" && el.type === "checkbox" && el.disabled)) return true
    return [...el.attributes].some((a) => /^on|^style$|^srcdoc$|^srcset$|^formaction$/i.test(a.name)) || /^(javascript|vbscript):$/i.test(el.protocol ?? "") || (el.protocol === "data:" && !/^data:image\//i.test(el.href)) || (el.id && el.id !== "")
  }
  for (const [name, fn, own] of [["renderHit", (x) => R.renderHit(x), true], ["renderHit with lead", (x) => R.renderHit(x, 12), true], ["renderInline", (x) => R.renderInline(x), false], ["renderNote", (x) => R.renderNote(x), false]]) {
    for (let i = 0; i < count; i++) {
      const words = []
      let x = ""
      for (let j = 1 + Math.floor(next() * 9); j > 0; j--) x += pick(PIECES) + (next() < 0.25 ? (words.push(`q${++n}z`), words.at(-1)) : "")
      let html
      try {
        html = fn(x)
      } catch (e) {
        add(`${name}: ERROR ${String(e).slice(0, 80)}`, { x })
        continue
      }
      box.innerHTML = html
      const before = window.hits
      const wrong = [...box.querySelectorAll("*")].filter(bad)
      if (wrong.length) add(`${name}: UNSAFE`, { x, html, el: wrong[0].outerHTML })
      if (own) {
        if (/[\ue002\ue003]|%EE%80%8[23]/.test(html) && !/[\ue002\ue003]|%EE%80%8[23]/.test(x)) add(`${name}: marks left`, { x, html })
        if (/undefined/.test(html)) add(`${name}: undefined`, { x, html })
        if (/\[\[\[w\]\]\]/.test(x) && !box.querySelector("b")) add(`${name}: no hit is bold`, { x, html })
        const lost = words.filter((w) => !box.textContent.includes(w) && !html.includes(w))
        if (lost.length && name === "renderHit") add(`${name}: words that are gone`, { x, html, lost })
      }
      for (const e of box.querySelectorAll("a, b, img")) if (/^on/.test(e.getAttributeNames().join())) add("handler", { x })
      for (const type of ["mouseover", "click"]) for (const e of box.querySelectorAll("*")) if (e.localName !== "a") e.dispatchEvent(new Event(type))
      if (window.hits !== before) add(`${name}: CODE RAN`, { x, html })
      add(`${name}: shown`)
      if (i % 500 === 0) await new Promise((r) => setTimeout(r))
    }
  }
  await new Promise((r) => setTimeout(r, 1500))
  return { hits: window.hits, kinds }
}, 25_000)
console.log(`##### code that ran: ${result.hits}`)
for (const [kind, { n, examples }] of Object.entries(result.kinds).sort()) {
  console.log(`${kind}: ${n}`)
  for (const e of examples) console.log(`      ${JSON.stringify(e).slice(0, 900)}`)
}
await browser.close()
