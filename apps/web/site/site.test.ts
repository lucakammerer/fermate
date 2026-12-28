import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vitest"
import { planUntil } from "./plan"

const root = join(import.meta.dirname, "../../..")
const read = (name: string) => readFileSync(join(import.meta.dirname, name), "utf8")
const [page, english] = [read("index.html"), read("en.html")]
/** The text of an element as the browser shows it. */
const shown = (start: RegExp, html = page) => /^([\s\S]*?)<\/pre>/.exec(html.slice(start.exec(html)!.index).replace(/^<[^>]+>/, ""))![1].replace(/<[^>]+>/g, "").replaceAll("&gt;", ">")

it("shows lines that are in the sample data", () => {
  expect(readFileSync(join(root, "demo/Lineare Algebra/Eigenwerte.md"), "utf8")).toContain(shown(/<pre id="excerpt">/))
})

it("has the same install command as the README", () => {
  const command = shown(/<pre tabindex="0">/)
  expect(command).toMatch(/^docker run /)
  expect(readFileSync(join(root, "README.md"), "utf8")).toContain(`\n${command}\n`)
  expect(shown(/<pre tabindex="0">/, english)).toBe(command)
})

it("is the same page in both languages", () => {
  const tags = (html: string) => [...html.matchAll(/<\/?\w+/g)].join(" ")
  expect(tags(english)).toBe(tags(page))
  expect(english).not.toMatch(/[äöüß]/i)
})

it("tells search engines which pages there are", () => {
  const pages = { "/": page, "/en": english, "/datenschutz": read("datenschutz.html") }
  const site = "https://fermate.lucakammerer.de"
  expect([...read("public/sitemap.xml").matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1])).toEqual(Object.keys(pages).map((path) => site + path))
  expect(read("public/robots.txt")).toContain(`\nSitemap: ${site}/sitemap.xml\n`)
  for (const [path, html] of Object.entries(pages)) expect(html).toContain(`<link rel="canonical" href="${site}${path}" />`)
  for (const [path, html] of Object.entries({ "/": page, "/en": english })) {
    for (const [lang, to] of [["de", "/"], ["en", "/en"], ["x-default", "/en"]]) expect(html).toContain(`<link rel="alternate" hreflang="${lang}" href="${site}${to}" />`)
    const data = JSON.parse(/ld\+json">([^]*?)<\/script>/.exec(html)![1]) as { url: string; description: string }
    expect(data.url).toBe(site + path)
    expect(html).toContain(`<meta name="description" content="${data.description}" />`)
  }
})

it.each([10, 28, 42])("plans every card before an exam in %i days and all of them again on the last day", (days) => {
  const { counts, learned, perDay } = planUntil(days, new Date(2026, 11, 28))
  expect([counts.length, learned, counts.at(-1)]).toEqual([days, 300, 300])
  expect(Math.max(...counts.slice(0, -1))).toBeLessThan(150)
  expect(perDay).toBe(days === 10 ? 38 : 20)
})
