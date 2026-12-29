import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { type Card, extractLinks, parseCards } from "@fermate/core"
import { type ImportPlan, Vault, applyPlan } from "@fermate/core/node"
import { IMPORTERS } from "@fermate/importers"
import { it } from "vitest"
import { type Rng, Tally, rng } from "./util"

const bytes = (s: string) => new TextEncoder().encode(s)
const string = (c: string | Uint8Array) => (typeof c === "string" ? c : Buffer.from(c).toString())
const run = (kind: string, src: Map<string, string>): ImportPlan => IMPORTERS[kind](new Map([...src].map(([k, v]) => [k, bytes(v)])))

interface Made {
  src: Map<string, string>
  /** Words of which each has to be somewhere. */
  words: string[]
  /** The label of each link and the mark of the file it leads to. */
  links: [label: string, mark: string][]
}

async function check(title: string, kind: string, make: (r: Rng) => Made, count: number, old: Record<string, string> = {}) {
  const tally = new Tally()
  for (let seed = 1; seed <= count; seed++) {
    const { src, words, links } = make(rng(seed))
    const example = () => ({ seed, src: Object.fromEntries(src) })
    let plan: ImportPlan
    try {
      plan = run(kind, src)
    } catch (e) {
      tally.add(`ERROR ${String(e).slice(0, 80)}`, example())
      continue
    }
    const all = plan.files.map((f) => string(f.content)).join("\n")
    for (const w of words) tally.add(all.includes(w) ? "word" : plan.warnings.length ? "LOST word, with a warning" : "LOST word", all.includes(w) ? undefined : { w, ...example(), files: plan.files.map((f) => [f.path, string(f.content)]) })
    const paths = plan.files.map((f) => f.path)
    if (new Set(paths).size < paths.length) tally.add("two files with one path", { paths, ...example() })
    const dir = mkdtempSync(join(tmpdir(), "zz-import-"))
    for (const [path, text] of Object.entries(old)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), text)
    }
    const v = await Vault.open(dir)
    try {
      applyPlan(v, plan)
      const notes = v.files().filter((f) => f.kind === "note").map((f) => [f.path, v.read(f.path).content] as const)
      if (notes.length < plan.files.filter((f) => /\.md$/i.test(f.path)).length) tally.add("a note is not in the index", example())
      for (const [label, mark] of links) {
        const holder = notes.find(([, text]) => text.includes(label))
        if (!holder) {
          tally.add("link: its label is gone", { label, ...example() })
          continue
        }
        const lines = holder[1].split("\n")
        const at = lines.findIndex((l) => l.includes(label))
        // The link stands right behind its label in every export.
        const after = lines[at].slice(lines[at].indexOf(label) + label.length)
        const wiki = /^[^[]*?!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/.exec(after)
        const md = /^[^[]*?\[[^\]]*\]\(([^)]+)\)/.exec(after)
        const lead = wiki ? v.lead(wiki[1], holder[0]) : md ? v.lead(decodeURI(md[1]), holder[0], true) : undefined
        const target = lead && v.readRaw(lead.path).toString()
        if (!wiki && !md) tally.add("link: became text", { line: lines[at], ...example() })
        else if (!target) tally.add("link: leads nowhere", { line: lines[at], in: holder[0], paths, ...example() })
        else if (!target.includes(mark)) tally.add("link: WRONG file", { line: lines[at], in: holder[0], leads: lead!.path, mark, paths, ...example() })
        else if (lead!.anchor.startsWith("#^") && !v.locateBlock(lead!.anchor.slice(2))) tally.add("link: its block is gone", { line: lines[at], ...example() })
        else tally.add("link: right")
      }
    } catch (e) {
      tally.add(`ERROR in the vault ${String(e).slice(0, 80)}`, { e: String(e), ...example() })
    } finally {
      await v.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
  tally.print(`${title} (${count})`)
}

const NAMES = ["Cell", "Cell", "cell", "Über Zell", "A B", "a.b", "C++ (intro)", "x, y & z", "100% sure", "What?", "#1 list", "[draft] x", "a|b", "Q: A", "e\u0301", "Notes", "1", "\u65e5\u672c\u8a9e", ".NET", "it's", "a - b", "Untitled", "CON", "x_all", "A__B", "a's \"b\"", "\u{1f9e0} brain", "end.", "x=1;y", "50%25"]
let n = 0
const word = (list: string[]) => {
  list.push(`w${++n}q`)
  return list.at(-1)!
}
const hex = (r: Rng) => Array.from({ length: 32 }, () => r.int(16).toString(16)).join("")
const LINES = ["", "", "text WORD more", "- WORD", "  - WORD", "\t- WORD", "1. WORD", "> WORD", "**WORD** and *x*", "`WORD`", "```js\nWORD\n```", "```\n[x](y.md) WORD", "$WORD$", "$$\nWORD\n$$", "## WORD", "| WORD | b |", "Name: WORD", "a:: WORD", "- a :: WORD", "- [ ] WORD", "<aside>\nWORD\n</aside>", "WORD >> WORD", "{{WORD}}", "a [WORD](https://example.com/a_(b)) c", "[WORD", "WORD](x", "![](https://example.com/WORD.png)", "    WORD", "~~WORD~~ ~~~", "``WORD``", "---", "WORD\\", "<!-- WORD -->", "%% WORD %%", "[[WORD]]", "#WORD", "[^1]: WORD", "- ```\n  WORD\n  ```", "a ` b WORD", "std::WORD", "\\[WORD\\]"]

function notion(r: Rng): Made {
  const src = new Map<string, string>()
  const words: string[] = []
  const links: Made["links"] = []
  const enc = (p: string) => p.split("/").map((s) => encodeURIComponent(s).replace(/[()']/g, (c) => (r.chance(0.5) ? c : `%${c.charCodeAt(0).toString(16)}`))).join("/")
  const pages: { path: string; mark: string; dir: string }[] = []
  const count = 2 + r.int(6)
  const dirs = [""]
  for (let i = 0; i < count; i++) {
    const id = hex(r)
    // Notion leaves these out of the names of files itself.
    const name = r.pick(NAMES).replace(/[/:?|"\\*<>#]/g, r.pick(["", " "])).trim()
    const dir = r.pick(dirs)
    const path = `${dir}${name} ${id}.md`
    pages.push({ path, dir, mark: `MARK${++n}q` })
    dirs.push(r.chance(0.5) ? `${dir}${name} ${id}/` : `${dir}${name}/`)
  }
  const files = Array.from({ length: r.int(3) }, () => ({ path: `${r.pick(dirs)}${r.pick(["image.png", "Untitled.png", "a b (1).pdf", "x.png", "Cell"])}`, mark: `FILE${++n}q` }))
  for (const f of files) if (!src.has(f.path)) src.set(f.path, f.mark)
  for (const p of pages) {
    const lines = [`# ${p.mark}`, ""]
    if (r.chance(0.3)) lines.push(`Status: ${word(words)}`, `Tags: ${word(words)}, b`, "")
    for (let i = r.int(5); i > 0; i--) lines.push(r.pick(LINES).replace(/WORD/g, () => word(words)))
    for (let i = r.int(3); i > 0; i--) {
      const q = r.pick([...pages, ...files.filter((f) => src.get(f.path) === f.mark)])
      const label = `L${++n}q`
      const up = p.dir.split("/").slice(0, -1)
      const to = q.path.split("/")
      while (up.length && to.length > 1 && up[0] === to[0]) (up.shift(), to.shift())
      const href = `${"../".repeat(up.length)}${enc(to.join("/"))}`
      const text = r.pick(["here", q.path.split("/").pop()!.replace(/ [0-9a-f]{32}\.md$/, ""), "see [1]", href]).replace(/[[\]]/g, r.pick(["", "\\$&"]))
      lines.push("", `${r.pick(["", "- ", "| a | ", "**x** "])}${label} [${text}](${href}) end`)
      links.push([label, q.mark])
    }
    src.set(p.path, lines.join("\n"))
  }
  return { src, words, links }
}

function logseq(r: Rng): Made {
  const src = new Map<string, string>()
  const words: string[] = []
  const links: Made["links"] = []
  const uuid = () => `${hex(r).slice(0, 8)}-1111-4111-8111-${hex(r).slice(0, 12)}`
  const used = new Set<string>()
  const pages: { name: string; path: string; mark: string; block?: string }[] = []
  for (let i = 2 + r.int(5); i > 0; i--) {
    const name = r.pick([...NAMES, "Bio/Cell", "Bio/Cell/Wall", "bio", "A/B"])
    if (used.has(name.toLowerCase())) continue
    used.add(name.toLowerCase())
    const file = name.replace(/\//g, "___").replace(/[%:?|"\\*<>#]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(/^\./, "%2E")
    pages.push({ name, path: `pages/${file}.md`, mark: `MARK${++n}q`, block: r.chance(0.6) ? uuid() : undefined })
  }
  pages.push({ name: "Oct 19th, 2025", path: "journals/2025_10_19.md", mark: `MARK${++n}q` })
  const files = [{ path: "assets/image_1.png", mark: `FILE${++n}q` }, { path: "assets/a b.png", mark: `FILE${++n}q` }]
  for (const f of files) src.set(f.path, f.mark)
  const blocks = LINES.filter((l) => l && !/^\s*([-1]|---)/.test(l) && l !== "- WORD")
  for (const p of pages) {
    const lines: string[] = []
    if (r.chance(0.3)) lines.push(`tags:: ${word(words)}, [[b]]`, `kind:: ${word(words)}`, "")
    lines.push(`- ${p.mark}`)
    if (p.block) lines.push(`  id:: ${p.block}`)
    let depth = 0
    for (let i = r.int(6); i > 0; i--) {
      depth = Math.min(depth + 1, r.int(3))
      const pad = "\t".repeat(depth)
      const text = r.pick(blocks).replace(/WORD/g, () => word(words)).split("\n").join(`\n${pad}  `)
      lines.push(`${pad}- ${text}${r.chance(0.3) ? " #card" : ""}`)
      if (r.chance(0.2)) lines.push(`${pad}  collapsed:: true`)
      if (r.chance(0.2)) lines.push(`${pad}  ${word(words)} second line`)
      if (r.chance(0.1)) lines.push(`${pad}  key:: ${word(words)}`)
      if (r.chance(0.1)) lines.push(`${pad}  id:: ${uuid()}`)
    }
    for (let i = r.int(4); i > 0; i--) {
      const q = r.pick(pages)
      const label = `L${++n}q`
      const kinds = [`[[${q.name}]]`, `[text]([[${q.name}]])`, `{{embed [[${q.name}]]}}`, ...(q.block ? [`((${q.block}))`, `[text](((${q.block})))`, `{{embed ((${q.block}))}}`] : [])]
      const f = r.pick(files)
      if (r.chance(0.2)) {
        lines.push(`- ${label} ![x](../${f.path.replace(/ /g, r.pick([" ", "%20"]))})`)
        if (!lines.at(-1)!.includes("a b")) links.push([label, f.mark])
        continue
      }
      if (/[[\]|]/.test(q.name)) continue
      lines.push(`- ${label} ${r.pick(kinds)} end${r.chance(0.2) ? " #card" : ""}`)
      links.push([label, q.mark])
    }
    src.set(p.path, lines.join("\n"))
  }
  return { src, words, links }
}

function remnote(r: Rng): Made {
  const words: string[] = []
  const links: Made["links"] = []
  const count = 3 + r.int(10)
  const ids = Array.from({ length: count }, (_, i) => `${r.pick(["r", "R_", "x-"])}${i}${r.pick(["", "Ab", "_"])}`)
  const text = () => {
    const w = word(words)
    return r.pick<unknown>([w, w, `${w} :: b`, `a >> ${w}`, `{{${w}}}`, `- ${w}`, `# ${w}`, `${w}\nsecond`, `\`${w}`, `$${w}`, { i: "m", text: w, b: true }, { i: "m", text: ` ${w} `, l: true }, { i: "m", text: w, code: true }, { i: "m", text: w, q: true }, { i: "x", text: w }, { i: "m", text: w, cId: "1" }, { i: "m", text: w, cId: "2" }, { i: "m", text: w, url: "https://example.com/a b" }, { i: "m", text: w, iUrl: "https://example.com" }, { i: "o", text: w, language: "js" }, { i: "zz", text: w }, { i: "s", text: w }, 5])
  }
  const marks = ids.map(() => `MARK${++n}q`)
  const parents = ids.map((_, i) => (i && r.chance(0.75) ? r.int(i) : -1))
  const docs = ids.map((id, i) => {
    const key: unknown[] = [`${marks[i]} `, ...Array.from({ length: r.int(3) }, text)]
    if (r.chance(0.3)) {
      const to = r.int(count)
      const label = `L${++n}q`
      key.push(` ${label} `, { i: "q", _id: ids[to] }, " end")
      links.push([label, marks[to]])
    }
    const listed = r.chance(0.8)
    return {
      _id: id,
      key: r.chance(0.05) ? undefined : key,
      ...(r.chance(0.4) ? { value: Array.from({ length: 1 + r.int(2) }, text) } : {}),
      ...(r.chance(0.3) ? { type: r.pick([1, 2]) } : {}),
      parent: parents[i] < 0 ? null : ids[parents[i]],
      children: listed ? ids.filter((_, j) => parents[j] === i) : [],
    }
  })
  const kept = docs.map((d, i) => (d.key ? marks[i] : ""))
  const src = new Map([["rem.json", JSON.stringify({ docs })]])
  const has = (w: string) => JSON.stringify(docs).includes(w)
  return { src, words: [...words.filter(has), ...kept.filter(Boolean)], links: links.filter(([l, m]) => has(l) && kept.includes(m)) }
}

const OLD = { "Cell.md": "old", "Notes.md": "old", "image.png": "old", "A B.md": "old", "bio/Cell.md": "old", "Other/a.b.md": "old", "assets/image_1.png": "old", "1.md": "old" }
for (const [name, make, count] of [["notion", notion, 900], ["logseq", logseq, 900], ["remnote", remnote, 900]] as const) {
  it(name, { timeout: 900_000 }, async () => {
    await check(`${name} into an empty vault`, name, make, count)
    n = 0
    await check(`${name} into a vault with notes of the same names`, name, make, 300, OLD)
  })
}

it("cards of Logseq", () => {
  const tally = new Tally()
  const fronts = ["WORD", "WORD and more", "`code` WORD", "**WORD**", "$x$ WORD", "WORD std::vector", "a :: WORD", "WORD >> b", "WORD?", "[[Page]] WORD", "WORD (x)", "TODO WORD", "WORD [link](https://example.com/x)", "WORD {{cloze HIDE}}", "{{cloze HIDE}} WORD", "{{cloze HIDE \\\\ hint}} WORD", "$$ x {{cloze HIDE}} $$ WORD", "{{cloze $x^{2}$ HIDE}} WORD", "{{cloze HIDE \\\\ $a^{2}}}$ }} WORD", "WORD\n  HIDE line", "WORD\n  ```\n  HIDE\n  ```", "WORD\n\n  HIDE", "# WORD", "WORD {{video https://example.com/v}}", "WORD ((x))"]
  const props = ["", "\n  card-last-score:: 5\n  card-repeats:: 2", "\n  id:: 11111111-1111-4111-8111-111111111111", "\n  collapsed:: true", "\n  source:: BOOK"]
  const children = ["", "\n\t- ANSWER", "\n\t- ANSWER\n\t\t- deep", "\n\t- a\n\t- ANSWER", "\n\t- ```\n\t  ANSWER\n\t  ```", "\n\t- a >> ANSWER", "\n\t- {{cloze ANSWER}}", "\n\t- $$ANSWER$$", "\n\t- ![](../assets/ANSWER.png)", "\n\t- [[ANSWER]]"]
  for (const f of fronts) for (const tag of [" #card", " [[card]]", " #[[card]]", "#card "]) for (const p of props) for (const c of children) {
    const [first, ...rest] = f.split("\n")
    const text = tag.startsWith(" ") ? `${first}${tag}${rest.length ? `\n${rest.join("\n")}` : ""}` : `${tag}${f}`
    const md = `- ${text}${p}${c}`
    const plan = run("logseq", new Map([["pages/P.md", md]]))
    const out = string(plan.files[0].content)
    const cards = parseCards("P.md", out)
    const wants = f.includes("{{cloze") ? "cloze" : c ? "basic" : "none"
    const is = (x: Card) => (wants === "cloze" ? x.kind === "cloze" && x.back.includes("HIDE") && !x.front.includes("HIDE") : x.front.includes("WORD") && x.back.includes("ANSWER"))
    const kind = wants === "none" ? "no answer in Logseq" : cards.some(is) ? "card" : plan.warnings.length ? "NO CARD, with a warning" : "NO CARD"
    tally.add(kind, kind === "NO CARD" || kind === "NO CARD, with a warning" ? { md, out, cards: cards.map((x) => [x.front, x.back]) } : undefined)
    for (const w of ["WORD", "HIDE", "ANSWER", "BOOK"]) if (md.includes(w) && !out.includes(w)) tally.add("LOST text", { w, md, out })
  }
  tally.print("cards of Logseq")
})

it("small things", async () => {
  const out = (kind: string, src: Record<string, string>) => {
    try {
      const p = run(kind, new Map(Object.entries(src)))
      return JSON.stringify([p.files.map((f) => [f.path, string(f.content)]), p.warnings])
    } catch (e) {
      return `ERROR ${e}`
    }
  }
  const id = "0123456789abcdef0123456789abcdef"
  console.log("##### small things")
  for (const [name, kind, src] of [
    ["a first line with a colon", "notion", { [`P ${id}.md`]: "# P\n\nNucleus: holds the DNA\n\nmore" }],
    ["two lines with a colon", "notion", { [`P ${id}.md`]: "# P\n\nNucleus: holds the DNA\nWall: only plants\n- list\n\nmore" }],
    ["code signs in text", "notion", { [`P ${id}.md`]: "# P\n\nuse std::vector here\n\na >> b\n\n{{x}} y" }],
    ["code signs in a list", "logseq", { "pages/P.md": "- use std::vector here\n- a >> b\n- {{x}} y\n- if (a :: b)" }],
    ["hint with braces", "logseq", { "pages/P.md": "- the {{cloze answer \\\\ hint}}}} end #card\n- {{cloze a \\\\ \\frac{x}{y}}} b\n- {{cloze a \\\\ {{x}} }} b" }],
    ["private letters", "logseq", { "pages/P.md": "- a \uE0000\uE002 b \uE0011\uE002\n- \uE0030\uE003 c" }],
    ["a letter that means itself", "notion", { "P.md": "a `\uE0010\uE002` b" }],
    ["one private letter without code", "notion", { "P.md": "a \uE0015\uE002 b" }],
    ["one private letter without code", "remnote", { "P.md": "a \uE0015\uE002 b" }],
    ["one private letter without code", "logseq", { "pages/P.md": "- a \uE0015\uE002 b" }],
    ["code after a lone CR", "remnote", { "P.md": "see `x`\r~~~ `\nWORDS that stay\n~~~\nmore\n" }],
    ["code after U+2028", "notion", { "P.md": "see ` x\u2028```js `\nWORDS that stay\n```\nmore\n" }],
    ["code without an end in a block", "logseq", { "pages/P.md": "- ```\n  x\n- [[B]] #card\n\t- answer\n- {{cloze y}}", "pages/B.md": "- b" }],
    ["hint with a macro", "logseq", { "pages/P.md": "- {{cloze a \\\\ {{x}} }} b" }],
    ["private letters", "notion", { "P.md": "a \uE0000\uE002 b `c`" }],
    ["private letters", "remnote", { "P.txt": "a \uE0000\uE002 b `c`" }],
    ["windows lines", "logseq", { "pages/P.md": "a:: b\r\n- x #card\r\n\t- y\r\n" }],
    ["paths", "notion", { "../x.md": "1", "/etc/y.md": "2", "a/../../z.md": "3", "a//b.md": "4", ".fermate/reviews.jsonl": "5", "a/": "6", "con.md": "7" }],
    ["paths", "logseq", { "pages/..___..___x.md": "- 1", "pages/%2E%2E%2Fy.md": "- 2", "pages/___.md": "- 3", "pages/.fermate___z.md": "- 4", "journals/x.md": "- 5", "pages/2025-10-19.md": "- 6", "journals/2025_10_19.md": "- 7", "pages/Journal___2025-10-19.md": "- 8", "../q.md": "- 9" }],
    ["paths", "markdown", { "../x.md": "1", ".fermate/reviews.jsonl": "2", ".obsidian/app.json": "{}", "a/.b/c.md": "4", "node_modules/x.md": "5" }],
    ["csv", "notion", { [`D ${id}.csv`]: "Name,Tags\nview,1\n", [`D ${id}_all.csv`]: "\ufeffName,Tags\nview,1\n\"other | \"\"x\"\"\nline\",2,extra\n", [`D ${id}/view ${"f".repeat(32)}.md`]: "# view\n\nTags: 1\n\nbody" }],
    ["csv with only a view", "notion", { "D.csv": "a;b\n1;2\n", "D.md": "# D\n[D](D.csv)" }],
    ["markdown notes with latin letters", "markdown", { "a.md": "x" }],
    ["empty", "notion", {}],
    ["a rem in a circle", "remnote", { "r.json": JSON.stringify({ docs: [{ _id: "a", key: ["A"], parent: "b", children: ["b"] }, { _id: "b", key: ["B"], parent: "a", children: ["a"] }, { _id: "c", key: ["C"], parent: "gone" }] }) }],
    ["rems of two backups", "remnote", { "r.json": JSON.stringify({ docs: [{ _id: "a", key: ["A"], children: ["b"] }, { _id: "b", key: ["B"], value: ["1"], parent: "a" }] }), "s.json": JSON.stringify({ docs: [{ _id: "a", key: ["A"], children: ["b"] }, { _id: "b", key: ["B"], value: ["1"], parent: "a" }] }) }],
    ["an unknown json", "remnote", { "r.json": "{\"a\":1}", "x.png": "p" }],
  ] as [string, string, Record<string, string>][]) console.log(`${kind}, ${name}: ${out(kind, src).slice(0, 1800)}`)
})

it("an import again, after the vault was used", async () => {
  const cases: [string, string, Record<string, string>, (s: Record<string, string>) => Record<string, string>][] = [
    ["remnote", "linked rem", { "r.json": JSON.stringify({ docs: [{ _id: "a", key: ["Cell"], children: ["b", "c"] }, { _id: "b", key: ["Wall"], value: ["outside"], parent: "a" }, { _id: "c", key: ["see ", { i: "q", _id: "b" }], parent: "a" }] }) }, (s) => ({ "r.json": s["r.json"].replace("outside", "changed in RemNote") })],
    ["logseq", "card with an id", { "pages/Cell.md": "- wall #card\n  id:: 11111111-1111-4111-8111-111111111111\n\t- outside\n- see ((11111111-1111-4111-8111-111111111111)) [[Other]]", "pages/Other.md": "- x #card\n\t- y" }, (s) => ({ ...s, "pages/Cell.md": `${s["pages/Cell.md"]}\n- new` })],
    ["notion", "plain", { "Cell 0123456789abcdef0123456789abcdef.md": "# Cell\n\na >> b\n\n[Other](Other%20ffffffffffffffffffffffffffffffff.md)", "Other ffffffffffffffffffffffffffffffff.md": "# Other\n\nx >> y" }, (s) => ({ ...s, "Other ffffffffffffffffffffffffffffffff.md": "# Other\n\nx >> y\n\nnew text" })],
  ]
  for (const [kind, name, first, change] of cases) {
    const dir = mkdtempSync(join(tmpdir(), "zz-again-"))
    const v = await Vault.open(dir)
    const show = () => v.cards().map((c) => `   ${c.path} | ${c.key} | ${c.front} => ${c.back} | reviews ${v.state(c.key)?.history.length ?? 0}`).join("\n")
    try {
      applyPlan(v, run(kind, new Map(Object.entries(first))))
      for (const c of [...v.cards()]) await v.grade(c.key, 3)
      const c = v.cards()[0]
      if (c.kind !== "list") await v.updateBlock(c.blockId!, `${c.front} >> my own answer`)
      console.log(`##### ${kind}, ${name}: imported, reviewed, first card edited\n${show()}`)
      const r1 = applyPlan(v, run(kind, new Map(Object.entries(first))))
      console.log(`again: ${JSON.stringify(r1)}\n${show()}`)
      const r2 = applyPlan(v, run(kind, new Map(Object.entries(change(first)))))
      console.log(`a newer export: ${JSON.stringify(r2)}\n${show()}`)
      for (const f of v.files().filter((f) => f.kind === "note")) for (const l of extractLinks(v.read(f.path).content, 0)) console.log(`   link ${f.path}: ${l.target} -> ${v.lead(l.target, f.path)?.path}`)
    } catch (e) {
      console.log("ERROR", kind, String(e))
    } finally {
      await v.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
})
