// Random HTML through the list of the app, checked by a real browser.
import { chromium } from "playwright-core"
import { renderInline, renderMarkdown } from "../apps/web/src/lib/render"

const PIECES = ["<", ">", "</", "/>", "<!--", "-->", "--!>", "<!-->", "<!", "<?", "<![CDATA[", "]]>", "\"", "'", "`", "=", " ", "\n", "\n\n", "\t", "\0", "/", "\\", "&", "&lt;", "&gt;", "&quot;", "&#60;", "&colon;", "&Tab;", "a", "x", "img", "svg", "math", "mtext", "style", "script", "form", "button", "iframe", "input", "kbd", "pre", "code", "table", "td", "details", "mark", "title", "textarea", "noscript", "template", "IMG", "ScRipt", "xlink:href", "<img ", "<a ", "<mark class=\"cloze\" ", "<svg>", "<math>", "<style>", "<kbd>", "</kbd>", "<pre>", "</pre>", "<code>", "<form>", "<base ", "<meta ", "src=", "href=", "href=\"", "src='", "onerror=alert(1)", " onclick=\"x\"", "style=\"x\"", "id=a", "class=dialog", "title=\"", "alt='", "javascript:", "java\tscript:", "JaVaScRiPt:", "data:text/html,", "vbscript:", "[a](", "![a](", "![", "](", ")", "[", "]", "https://a.b", "<https://a.b", "{{", "}}", "==", "**", "- ", "| a |\n| --- |\n| ", " |", "> ", "# ", "[[", "]]", "[^1]"]
let seed = 7
const random = (n: number) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * n)
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const page = await browser.newPage()
let bad = 0
for (let round = 0; round < 60; round++) {
  const batch = Array.from({ length: 5000 }, () => {
    const src = Array.from({ length: 2 + random(18) }, () => PIECES[random(PIECES.length)]).join("")
    return [src, random(2) ? renderMarkdown(src) : renderInline(src)]
  })
  const found = await page.evaluate((batch) => {
    const tags = new Set("a abbr audio b blockquote br caption center cite code col colgroup dd del details dfn div dl dt em figcaption figure font h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p picture pre q rp rt ruby s samp small source span strong sub summary sup table tbody td tfoot th thead tr u ul var video wbr input".split(" "))
    const attributes = new Set("align alt cite class color colspan controls datetime dir height href lang loop muted open poster reversed rowspan scope span src start title type valign value width data-wikilink checked disabled".split(" "))
    const out: string[] = []
    for (const [src, html] of batch) {
      const t = document.createElement("template")
      t.innerHTML = html
      for (const el of t.content.querySelectorAll("*")) {
        const name = el.localName
        const wrong = !tags.has(name) || [...el.attributes].some((a) => !attributes.has(a.name)) || (el as HTMLAnchorElement).protocol?.match(/script|data/)
        if (wrong) {
          out.push(JSON.stringify([src, html, el.outerHTML]))
          break
        }
      }
    }
    return out
  }, batch as [string, string][])
  bad += found.length
  for (const f of found.slice(0, 2)) console.log(f)
}
console.log(`${bad} of 300000 are wrong`)
for (const md of ["a <!-- x\n\ny --> b", "| a |\n| --- |\n| x<br>y |", "a < b and List<String> and Map<K, V> and <Überschrift>", "<center>\n\n# a\n\n</center>", "<details>\n<summary>S</summary>\n\n- a\n- b\n\n</details>", "<img src=\"a.png\" width=200 />", "<u>a</u> <font color=red>b</font> <span style=\"color:red\">c</span>", "<div align=\"center\">\n  <img src=\"x.png\" width=\"50%\">\n</div>", "- [ ] a\n- [x] b", "<iframe width=\"560\" src=\"https://www.youtube.com/embed/x\"></iframe>", "`<b>` and ```<i>```", "<pre>\n#include <stdio.h>\nint a = 1 < 2;\n</pre>"]) console.log(JSON.stringify(md), "\n   ", JSON.stringify(renderMarkdown(md)))
for (const [name, src] of [["a", "<div>\n" + '<a "'.repeat(25_000)], ["b", "<div>\n" + "<x '\"".repeat(20_000)], ["c", "<!--".repeat(25_000)], ["d", "[a](".repeat(25_000)]] as const) {
  const start = performance.now()
  renderMarkdown(src)
  console.log(`row ${name} ${Math.round(performance.now() - start)} ms`)
}
await browser.close()
