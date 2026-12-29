import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { importApkg } from "@fermate/anki"
import { parseCards } from "@fermate/core"
import { type ImportPlan, Vault, applyPlan } from "@fermate/core/node"
import { it } from "vitest"
import { ANSWER, MODELS, type Model, type Note, apkg } from "./apkg"
import { type Rng, Tally, rng } from "./util"

const PIECES = ["<br>", "<br>", "<br>", "<div>", "</div>", "- ", "* ", "+ ", "1. ", "# ", "## ", "> ", "| a | b |", "|", "---", "===", "```", "~~~", "$", "$5", "\\(x\\)", "\\[y\\]", "\\(", "`", "``", "{{", "}}", "{{c1::", "::", " :: ", ">>", " >> ", " <> ", " ;; ", "&lt;", "&gt;", "&gt;&gt;", "&amp;lt;", "&nbsp;", "<b>", "</b>", "<i>", "</i>", "<pre>", "</pre>", "<code>", "</code>", '<img src="a b.png">', "<img src=gone.png>", "[sound:x.mp3]", "[[", "]]", "[a](b", "![", "%%", "<!--", "-->", "&lt;!--", " ^abc", "^", "#tag ", "\\", "*", "_", "==", "~~", "<table><tr><td>", "</td><td>", "</td></tr></table>", "<ul><li>", "</li><li>", "</li></ul>", "<ol><li>", "</ol>", "\t", "\n", "  ", "<hr>", "http://example.com/a::b ", "<style>", "</style>", "$$", '<span style="color:red">', "</span>", '<a href="http://example.com/x">', "</a>", "&lt;b&gt;", "&#8364;", "&copy;", "a < b ", "[ ] ", "[x] ", "\u00a0", "\r\n", "&lt;details&gt;", "(", ")", "{", "}", "&#123;&#123;", "&lbrace;"]
let token = 0
/** Words that no other field has, with pieces between them. The first and the last word stand at the ends. */
function field(r: Rng, name: string, tokens: string[], ends = true): string {
  const word = () => {
    tokens.push(`${name}${++token}z`)
    return tokens.at(-1)!
  }
  let out = ends ? word() : ""
  for (let i = r.int(5); i >= 0; i--) out += r.pick(PIECES) + (r.chance(0.6) ? word() : "")
  return ends ? out + (r.chance(0.5) ? word() : "") : out + word()
}
const visible = (html: string, t: string) => {
  // What Anki does not show either: comments, styles and tags.
  const rest = html.replace(/<!--[^]*?(?:-->|$)|<(style|script)\b[^]*?(?:<\/\1>|$)/gi, "").replace(/<[a-z/!][^>]*(?:>|$)/gi, "")
  return rest.includes(t)
}

function check(title: string, make: (r: Rng, id: number) => { note: Note; sides: { ord: number; front: string[]; back: string[] }[]; all: string[] }, count: number, models = MODELS) {
  const tally = new Tally()
  const made = Array.from({ length: count }, (_, i) => make(rng(i + 1), 10_000 + i))
  // A field can close what another one opened only in its own file.
  const notes = made.map((m, i) => ({ ...m.note, deck: `D${i}` }))
  const plan = importApkg(apkg(notes, { models, media: { "a b.png": "1", "x.mp3": "2" } }))
  const file = new Map(plan.files.filter((f) => typeof f.content === "string").map((f) => [f.path, f.content as string]))
  const keyOf = new Map(plan.reviews.map((r) => [Number(r.id.slice(5)), r.key]))
  made.forEach(({ note, sides, all }, i) => {
    const text = file.get(`Anki/D${i}.md`) ?? ""
    const cards = new Map(parseCards("n.md", text).map((c) => [c.key, c]))
    const html = note.fields.join(" | ")
    const lost = all.filter((t) => !text.includes(t) && visible(note.fields.find((f) => f.includes(t))!, t))
    if (lost.length) tally.add("LOST text", { html, text, lost })
    const own = new Set<string>()
    for (const { ord, front, back } of sides) {
      const key = keyOf.get(1_600_000_000_000 + (note.id * 10 + ord) * 10)
      const card = key && cards.get(key)
      if (key) own.add(key)
      if (!card) {
        tally.add(key ? "review for a card that does not exist" : "no card", { html, text })
        continue
      }
      tally.add("card")
      const missing = (tokens: string[], side: string) => tokens.filter((t) => !side.includes(t) && visible(html, t))
      if (missing(front, card.front).length) tally.add("question without its text", { html, text, front: card.front })
      if (missing(back, card.back).length) tally.add("answer without its text", { html, text, back: card.back })
      if (back.some((t) => card.front.includes(t)) && !front.some((t) => back.includes(t))) tally.add("question shows the answer", { html, text, front: card.front })
    }
    const extra = [...cards.keys()].filter((k) => !own.has(k))
    if (extra.length) tally.add("cards that Anki does not have", { html, text, extra })
  })
  tally.print(`${title} (${count})`)
  console.log(plan.warnings.map((w) => w.slice(0, 200)).join("\n"))
}

it("Basic", { timeout: 600_000 }, () => {
  check("Basic notes", (r, id) => {
    const [front, back]: string[][] = [[], []]
    const fields = [field(r, "f", front, r.chance(0.7)), field(r, "b", back, r.chance(0.7))]
    return { note: { id, model: "Basic", fields, ords: [0] }, sides: [{ ord: 0, front, back }], all: [...front, ...back] }
  }, 6000)
})
it("Vocabulary and Reversed", { timeout: 600_000 }, () => {
  check("Vocabulary, two cards", (r, id) => {
    const t: string[][] = [[], [], [], []]
    const fields = t.map((list, i) => field(r, "wsme"[i], list))
    return { note: { id, model: "Vocabulary", fields, ords: [0, 1] }, sides: [{ ord: 0, front: [...t[0], ...t[1]], back: [...t[2], ...t[3]] }, { ord: 1, front: t[2], back: t[0] }], all: t.flat() }
  }, 4000)
  check("Reversed", (r, id) => {
    const t: string[][] = [[], []]
    const fields = t.map((list, i) => field(r, "fb"[i], list))
    return { note: { id, model: "Reversed", fields, ords: [0, 1] }, sides: [{ ord: 0, front: t[0], back: t[1] }, { ord: 1, front: t[1], back: t[0] }], all: t.flat() }
  }, 4000)
})
it("Cloze", { timeout: 600_000 }, () => {
  check("Cloze", (r, id) => {
    const [a, hidden, c, hint, extra]: string[][] = [[], [], [], [], []]
    const fields = [`${field(r, "a", a)}{{c1::${field(r, "h", hidden)}${r.chance(0.3) ? `::${field(r, "t", hint)}` : ""}}}${field(r, "c", c)}`, field(r, "e", extra)]
    return { note: { id, model: "Cloze", fields, ords: [0] }, sides: [{ ord: 0, front: [...a, ...c, ...hint], back: [...a, ...hidden, ...c] }], all: [...a, ...hidden, ...c, ...hint, ...extra] }
  }, 6000)
})
it("templates", { timeout: 600_000 }, () => {
  const parts = ["{{A}}", "{{B}}", "{{C}}", "{{#A}}", "{{/A}}", "{{^A}}", "{{#B}}", "{{/B}}", "{{^C}}", "{{/C}}", "{{type:B}}", "{{hint:C}}", "{{text:A}}", "{{furigana:B}}", "{{tts en_US:A}}", "{{type:cloze:A}}", "{{FrontSide}}", "{{Tags}}", "{{ C }}", "<br>", "word ", "<div class=x>", "</div>", "<hr id=answer>", '<hr id="answer">', "<script>var a = '{{A}}'</script>", "<style>.x{}</style>"]
  const models: Record<string, Model> = {}
  for (let i = 0; i < 400; i++) {
    const r = rng(i + 77)
    const side = () => Array.from({ length: 1 + r.int(5) }, () => r.pick(parts)).join("")
    models[`M${i}`] = { type: 0, fields: ["A", "B", "C"], templates: Array.from({ length: 1 + r.int(3) }, () => ({ qfmt: side(), afmt: (r.chance(0.5) ? ANSWER : "") + side() })) }
  }
  check("random templates, sides unchecked", (r, id) => {
    const t: string[][] = [[], [], []]
    const model = `M${id % 400}`
    const fields = t.map((list, i) => (r.chance(0.2) ? "" : `${(list.push(`${"abc"[i]}${++token}z`), list[0])}`))
    return { note: { id, model, fields, ords: models[model].templates.map((_, i) => i) }, sides: [], all: t.flat() }
  }, 4000, models)
})

const show = (v: Vault) => v.cards().map((c) => `${c.path} | ${c.key} | ${c.front} => ${c.back} | reviews ${v.state(c.key)?.history.length ?? 0}`)
async function inVault(fn: (apply: (plan: ImportPlan) => ReturnType<typeof applyPlan>, open: () => Vault, dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "zz-anki-"))
  const v = await Vault.open(dir)
  try {
    await fn((plan) => applyPlan(v, plan), () => v, dir)
  } finally {
    await v.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

it("a second import after the note got another card in Anki", async () => {
  // At first only the second template has a question, then the picture is added.
  const count = (cid: number) => (cid % 10 === 1 ? 5 : 1)
  const first = apkg([{ id: 700, model: "Picture", fields: ["Haus", "", "house"], ords: [1] }], { reviews: count })
  const second = apkg([{ id: 700, model: "Picture", fields: ["Haus", "PICTURE", "house"], ords: [0, 1] }], { reviews: count })
  await inVault(async (apply, open, dir) => {
    apply(importApkg(first))
    console.log(`##### first import, "Haus" was reviewed 5 times\n${show(open()).join("\n")}`)
    const r = apply(importApkg(second))
    console.log(`##### second import, "Haus" was reviewed 5 times and the picture once\n${JSON.stringify(r)}\n${show(open()).join("\n")}`)
    rmSync(join(dir, "Anki/Default.md"))
    open().sync()
    console.log(`##### and without the older file\n${show(open()).join("\n")}`)
  })
  await inVault(async (apply, open) => {
    // The other way: a card is deleted in Anki, and the package is imported into a new vault with the log of the old one.
    apply(importApkg(apkg([{ id: 700, model: "Vocabulary", fields: ["Haus", "", "house", ""], ords: [0, 1] }], { reviews: (cid) => (cid % 10 === 0 ? 7 : 2) })))
    console.log(`##### Vocabulary, Haus => house 7 reviews, house => Haus 2\n${show(open()).join("\n")}`)
    apply(importApkg(apkg([{ id: 700, model: "Vocabulary", fields: ["Haus", "", "house", ""], ords: [1] }], { reviews: () => 2 })))
    console.log(`##### the first card was deleted in Anki\n${show(open()).join("\n")}`)
  })
})

it("a second import after an edit in the vault", async () => {
  const notes: Note[] = [{ id: 1, model: "Basic", fields: ["one", "1"], ords: [0] }, { id: 2, model: "Basic", fields: ["two", "2"], ords: [0] }]
  await inVault(async (apply, open) => {
    apply(importApkg(apkg(notes)))
    const v = open()
    await v.updateBlock(v.cards()[0].blockId!, "one >> corrected")
    console.log(`##### edited in the vault\n${show(v).join("\n")}`)
    console.log(JSON.stringify(apply(importApkg(apkg(notes)))))
    console.log(`##### imported again\n${show(v).join("\n")}`)
  })
})

it("names and places", async () => {
  const media: Record<string, string> = { "../../evil.txt": "1", "/etc/x.png": "2", ".fermate/reviews.jsonl": "3", "a\\b.png": "4", "A.png": "5", "a.png": "6", "": "7", ".": "8", "..": "9", "x\n.png": "10", "con.png": "11", "a|b#c^d[e].png": "12", "%2e%2e%2fz.png": "13", "note.md": "- hidden >> card\n", "__proto__": "14", "course.md": "---\nexam: 2020-01-01\n---\n# X\n", "caf\u00e9.png": "15", "cafe\u0301.png": "16", [`${"l".repeat(300)}.png`]: "17" }
  const names = ["..", "../../out", "a::..::b", "::", "", " ", ".fermate::reviews", "node_modules::x", "x/y", "a\\b", "Default", "default", "DEFAULT", "media::a.png", "media/a.png", "A\u0000B", "course", "templates::q", "__proto__", "constructor", "l".repeat(500), "\u{1f9e0}".repeat(100), "a.md", "a", "a::b", "a.md::c"]
  const notes = names.map((deck, i): Note => ({ id: 100 + i, model: "Basic", fields: [`q${i}`, Object.keys(media).slice(i % 19, (i % 19) + 1).map((m) => `<img src="${m.replace(/"/g, "&quot;")}">`).join("")], ords: [0], deck }))
  await inVault(async (apply, open, dir) => {
    try {
      const plan = importApkg(apkg(notes, { media }))
      console.log(`##### names\n${plan.files.map((f) => JSON.stringify([f.path.length > 90 ? `${f.path.slice(0, 40)}...${f.path.length}` : f.path, typeof f.content === "string" ? f.content.slice(0, 160) : Buffer.from(f.content).toString().slice(0, 20)])).join("\n")}\n${plan.warnings.join("\n")}`)
      const r = apply(plan)
      console.log(`written ${r.written.length}, renamed ${JSON.stringify(r.renamed).slice(0, 1000)}, skipped ${r.skipped.length}, cards ${open().cards().length} of ${notes.length}`)
      const seen = new Set(open().cards().map((c) => c.front))
      console.log(`cards that are missing: ${notes.filter((n) => !seen.has(n.fields[0])).map((n) => JSON.stringify(n.deck)).join(", ")}; courses ${JSON.stringify(open().courses)}`)
    } catch (e) {
      console.log("ERROR", String(e).slice(0, 500))
    }
    console.log(readdirSync(dir).join(", "))
  })
})
it("small things", () => {
  const out = (n: Partial<Note>, models?: Record<string, Model>) => {
    try {
      const p = importApkg(apkg([{ id: 9, model: "Basic", fields: ["a", "b"], ords: [0], ...n }], { models }))
      return `${JSON.stringify(p.files.at(-1)?.content)} ${JSON.stringify(p.warnings)}`
    } catch (e) {
      return `ERROR ${e}`
    }
  }
  console.log("##### small things")
  for (const [name, n] of Object.entries<Partial<Note>>({
    "two dollars": { fields: ["costs $5", "or 6$"] },
    "one dollar each": { fields: ["$5", "x$"] },
    "cloze with several numbers": { model: "Cloze", fields: ["a {{c1,2::both}} b", ""], ords: [0, 1] },
    "cloze with braces in a formula": { model: "Cloze", fields: ["{{c1::\\(x_{a_{b}}\\)}} end", ""] },
    "cloze with spaced braces": { model: "Cloze", fields: ["{{c1::\\(\\frac{a}{b_{c} }\\)}} end", ""] },
    "cloze without cards": { model: "Cloze", fields: ["plain", "x"], ords: [] },
    "same cloze twice": { model: "Cloze", fields: ["{{c1::a}} and {{c1::b}} {{c2::c}}", ""], ords: [0, 1] },
    "less than": { fields: ["if a < b and c > d then", "a <b"] },
    "typed": { model: "Typed" },
    "code with entities": { fields: ["<code>&lt;div&gt; `x`</code>", "&lt;script&gt;alert(1)&lt;/script&gt;"] },
    "private letters": { fields: ["icon \uE0000\uE001 x", "\uE0005\uE001"] },
    "nested list": { fields: ["l", "<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>"] },
    "table": { fields: ["t", "<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>"] },
    "script": { fields: ["s", '<img src=x onerror="alert(1)"><a href="javascript:alert(1)">x</a><a href="data:text/html,x">y</a>'] },
    "many cards": { model: "Reversed", fields: ["a", "a"], ords: [0, 1] },
    "card twice of one template": { ords: [0] },
    "card without its template": { ords: [3] },
  })) console.log(`${name}: ${out(n)}`)
  console.log(`no templates: ${out({ model: "X" }, { X: { type: 0, fields: [], templates: [] } })}`)
})
