import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs"
import { expect, it } from "vitest"
import { planUntil } from "./plan"

const root = join(import.meta.dirname, "../../..")
const read = (name: string) => readFileSync(join(import.meta.dirname, name), "utf8")
const [page, english] = [read("index.html"), read("en.html")]
const text = (html: string) => html.replace(/<[^>]+>/g, "").replaceAll("&gt;", ">")
/** The text of an element as the browser shows it. */
const shown = (start: RegExp, html = page) => text(/^([\s\S]*?)<\/pre>/.exec(html.slice(start.exec(html)!.index).replace(/^<[^>]+>/, ""))![1])
const each = (pattern: RegExp, html = page) => [...html.matchAll(pattern)].map(([, ...parts]) => parts.map(text))

it.each([
  { lang: "de", html: page, algebra: "Lineare Algebra", lines: "Vektorräume", excerpt: "Eigenwerte", caches: "Rechnerarchitektur/Caches.md", pdf: "Rechnerarchitektur/Speicherhierarchie.pdf" },
  { lang: "en", html: english, algebra: "Linear Algebra", lines: "Vector Spaces", excerpt: "Eigenvalues", caches: "Computer Architecture/Caches.md", pdf: "Computer Architecture/Memory Hierarchy.pdf" },
])("shows lines, cards and files that are in the sample data, in $lang", async ({ lang, html, algebra, ...names }) => {
  const folder = join(root, "demo", lang)
  const demo = (name: string) => readFileSync(join(folder, name), "utf8")
  expect(demo(`${algebra}/${names.excerpt}.md`)).toContain(shown(/<pre id="excerpt">/, html))
  const lines = each(/<div class="line.*?>(.*?)<\/div>/g, html)
  expect(lines).toHaveLength(2)
  for (const [line] of lines) expect(demo(`${algebra}/${names.lines}.md`)).toContain(`\n- ${line}\n`)
  const cards = each(/<small>(.*?)<\/small><h4>(.*?)<\/h4><p>(.*?)<\/p>/g, html)
  expect(cards).toHaveLength(3)
  for (const [where, front, back] of cards) expect(demo(`${where.replace(", ", "/")}.md`)).toContain(`\n- ${front} >> ${back}\n`)
  const inOrder = (names: string[]) => names.sort((a, b) => a.localeCompare(b, lang))
  expect(each(/<li[^>]*>(\S.*?\.\w+)<\/li>/g, html).flat()).toEqual(inOrder(readdirSync(join(folder, algebra))))
  const isFolder = (name: string) => !name.includes(".")
  expect(each(/<li class="dir">(.*?)<\/li>/g, html).flat()).toEqual(inOrder(readdirSync(folder).filter(isFolder)))

  const [[onPage]] = each(/<div class="page">([^]*?)<\/div>/g, html)
  const pdf = await getDocument({ data: new Uint8Array(readFileSync(join(folder, names.pdf))) }).promise
  const { items } = await (await pdf.getPage(1)).getTextContent()
  const bare = (s: string) => s.replace(/\s/g, "")
  expect(bare(items.map((x) => ("str" in x ? x.str : "")).join(""))).toContain(bare(onPage))
  expect(demo(names.caches)).toContain(`\n- ${each(/data-text>(.*?)</g, html)[0][0]} >> `)
})

it("uses the words of the app", () => {
  const app = readFileSync(join(root, "apps/web/src/lib/i18n.tsx"), "utf8").split("const de")
  const own = read("scenes.ts").match(/\{ soon: .* \}/g)!
  for (const [i, html] of [english, page].entries()) {
    const word = (key: string) => new RegExp(`^  ${key}: "(.*)",$`, "m").exec(app[i])?.[1]
    for (const key of ["showAnswer", "again", "hard", "good", "easy", "highlightNote", "highlightCard", "question", "answer", "cancel", "save"]) expect(html, key).toContain(`>${word(key)}<`)
    for (const [, key, value] of own[1 - i].matchAll(/(\w+): "(.*?)"/g)) expect(value).toBe(word(key))
  }
})

it("says the same as the README about what is missing", () => {
  const list = /## What does not work yet\n\n([^]*?)\n\n/.exec(readFileSync(join(root, "README.md"), "utf8"))![1]
  expect(each(/<li>(.*?)<\/li>/g, english.slice(english.indexOf('id="missing"'))).map(([x]) => `- ${x}`).join("\n")).toBe(list)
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
