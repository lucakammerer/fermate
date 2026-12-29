import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { parseCards } from "@fermate/core"
import { Vault, applyPlan } from "@fermate/core/node"
import { strToU8, zipSync } from "fflate"
import { expect, it } from "vitest"
import { importApkg } from "./apkg"
import { convertNote } from "./foreign"

interface Template {
  qfmt: string
  afmt: string
}
interface AnkiNote {
  model?: string
  id?: number
  fields: string[]
  tags?: string
  deck?: string
  /** The cards by their template or cloze, 0 is the first. */
  ords?: number[]
}
interface AnkiCard {
  queue?: number
  reps?: number
  odid?: number
}

const ANSWER = "{{FrontSide}}\n\n<hr id=answer>\n\n"
const MODELS: Record<string, { type: number; fields: string[]; templates: Template[] }> = {
  Basic: { type: 0, fields: ["Front", "Back"], templates: [{ qfmt: "{{Front}}", afmt: `${ANSWER}{{Back}}` }] },
  Reversed: {
    type: 0,
    fields: ["Front", "Back"],
    templates: [
      { qfmt: "{{Front}}", afmt: `${ANSWER}{{Back}}` },
      { qfmt: "{{Back}}", afmt: `${ANSWER}{{Front}}` },
    ],
  },
  "Optional reversed": {
    type: 0,
    fields: ["Front", "Back", "Add Reverse"],
    templates: [
      { qfmt: "{{Front}}", afmt: `${ANSWER}{{Back}}` },
      { qfmt: "{{#Add Reverse}}{{Back}}{{/Add Reverse}}", afmt: `${ANSWER}{{Front}}` },
    ],
  },
  Cloze: { type: 1, fields: ["Text", "Back Extra"], templates: [{ qfmt: "{{cloze:Text}}", afmt: "{{cloze:Text}}<br>\n{{Back Extra}}" }] },
  Vocabulary: {
    type: 0,
    fields: ["Word", "Sound", "Meaning", "Example", "Source"],
    templates: [
      { qfmt: '<div class="w">{{Word}}</div>{{Sound}}', afmt: `${ANSWER}{{Meaning}}{{#Example}}<br>{{Example}}{{/Example}}` },
      { qfmt: "{{Meaning}}", afmt: `${ANSWER}{{Word}}` },
    ],
  },
  Kanji: {
    type: 0,
    fields: ["Kanji", "Reading", "Meaning", "Example"],
    templates: [
      { qfmt: "{{Kanji}}", afmt: "{{FrontSide}}<br>{{Reading}}<hr id=answer>{{Meaning}}" },
      { qfmt: "{{Example}}", afmt: `${ANSWER}{{Kanji}}` },
    ],
  },
}

/** A package as Anki writes it for older versions. */
function apkg(notes: AnkiNote[], { media = {}, reviews = [], card = () => ({}) }: { media?: Record<string, string>; reviews?: { cid: number; id: number }[]; card?: (cid: number) => AnkiCard } = {}): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "fermate-foreign-"))
  const db = new DatabaseSync(join(dir, "c.db"))
  try {
    db.exec(`CREATE TABLE col (models text, decks text);
      CREATE TABLE notes (id integer primary key, mid integer, tags text, flds text);
      CREATE TABLE cards (id integer primary key, nid integer, did integer, ord integer, queue integer, reps integer, odid integer);
      CREATE TABLE revlog (id integer primary key, cid integer, ease integer, time integer, type integer);`)
    const names = Object.keys(MODELS)
    const models = names.map((name, i) => {
      const { type, fields, templates } = MODELS[name]
      return [i + 1, { name, type, flds: fields.map((name, ord) => ({ name, ord })), tmpls: templates.map((t, ord) => ({ name: `Card ${ord + 1}`, ord, ...t })) }]
    })
    const decks = [...new Set(["Default", ...notes.map((n) => n.deck ?? "Default")])]
    db.prepare("INSERT INTO col VALUES (?, ?)").run(JSON.stringify(Object.fromEntries(models)), JSON.stringify(Object.fromEntries(decks.map((name, i) => [i + 1, { name }]))))
    notes.forEach((n, i) => {
      const id = n.id ?? 1000 + i
      db.prepare("INSERT INTO notes VALUES (?, ?, ?, ?)").run(id, names.indexOf(n.model ?? "Basic") + 1, n.tags ?? "", n.fields.join("\x1f"))
      for (const ord of n.ords ?? [0]) {
        const cid = id * 10 + ord
        const { queue = 0, reps = 0, odid = 0 } = card(cid)
        db.prepare("INSERT INTO cards VALUES (?, ?, ?, ?, ?, ?, ?)").run(cid, id, decks.indexOf(n.deck ?? "Default") + 1, ord, queue, reps, odid)
      }
    })
    for (const r of reviews) db.prepare("INSERT INTO revlog VALUES (?, ?, 3, 1000, 1)").run(r.id, r.cid)
    db.close()
    const files = Object.entries(media)
    return zipSync({
      "collection.anki21": new Uint8Array(readFileSync(join(dir, "c.db"))),
      media: strToU8(JSON.stringify(Object.fromEntries(files.map(([name], i) => [i, name])))),
      ...Object.fromEntries(files.map(([, content], i) => [i, strToU8(content)])),
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function imported(...args: Parameters<typeof apkg>) {
  const plan = importApkg(apkg(...args))
  const notes = plan.files.filter((f) => typeof f.content === "string").map((f) => [f.path, f.content as string] as const)
  return { plan, files: Object.fromEntries(notes), cards: notes.flatMap(([path, content]) => parseCards(path, content)) }
}
const sides = ({ cards }: ReturnType<typeof imported>) => cards.map((c) => [c.front, c.back])
const only = (note: AnkiNote) => sides(imported([note]))[0]

it("keeps the lines, formulas, links and marks of a field", () => {
  expect(only({ fields: ["one<div>two</div><div>three</div>", "H<sub>2</sub>O &amp; x&#x2070; &#8364;"] })).toEqual(["one\ntwo\nthree", "H<sub>2</sub>O & x⁰ €"])
  expect(only({ fields: ["<b>bold </b>and <i>it</i>", '<a href="https://a.b/c_(d)">page</a> <a href="#x">here</a>'] })).toEqual(["**bold** and *it*", "[page](https://a.b/c_%28d%29) here"])
  expect(only({ fields: ["\\(a &lt; b\\) [$]x^2[/$]", "\\[\\frac{1}{2}<br>+ 1\\]"] })).toEqual(["$a < b$ $x^2$", "$$\\frac{1}{2} + 1$$"])
  expect(only({ fields: ["steps", "<ol><li>mix</li><li>heat</li></ol>"] })).toEqual(["steps", "1\\. mix\n2\\. heat"])
  expect(only({ fields: ["code", "<pre>if a:\n  b >> c</pre>"] })).toEqual(["code", "`if a:`\n`  b >> c`"])
  expect(only({ fields: ["What does std::move do?", "a &lt;b&gt; tag"] })).toEqual(["What does `std::move` do?", "a \\<b> tag"])
})

it("keeps brackets with a backslash in code, where they are no formula", () => {
  expect(only({ fields: ["sed", "<code>s/\\(a\\)/\\1/</code> and \\(x^2\\)"] })).toEqual(["sed", "`s/\\(a\\)/\\1/` and $x^2$"])
  expect(only({ fields: ["bash", "<pre>PS1='\\[red\\]'\necho [$]x[/$]</pre>"] })).toEqual(["bash", "`PS1='\\[red\\]'`\n`echo [$]x[/$]`"])
  expect(only({ fields: ["both", "\\(a <code>b</code>\\)"] })).toEqual(["both", "$a b$"])
  const { files } = imported([{ model: "Cloze", fields: ["{{c1::sed}} <code>\\({{c2::a}}\\)</code>", ""] }])
  expect(files["Anki/Default.md"]).toContain("- {{c1::sed}} `\\(`{{c2::`a`}}`\\)`")
})

it("keeps images that stand in code or in a formula", () => {
  const media = { media: { "a.png": "1" } }
  const back = (html: string) => sides(imported([{ fields: ["q", html] }], media))
  const image = "![[Anki/media/a.png]]"
  expect(back('<pre>x <img src="a.png"> y\n  z</pre>')).toEqual([["q", `\`x\` ${image} \`y\`\n\`  z\``]])
  expect(back('<code><img src="a.png"></code>')).toEqual([["q", image]])
  expect(back('\\(a <img src="a.png">\\) \\[<img src="a.png">\\]')).toEqual([["q", `$a$ ${image} ${image}`]])
})

it("makes cards of clozes in code and of clozes in clozes", () => {
  const cloze = (text: string, ords: number[]) => imported([{ model: "Cloze", fields: [text, ""], ords }])
  const blank = '<mark class="cloze">[\u2026]</mark>'
  expect(sides(cloze("Use <code>p = {{c1::malloc::name}}(4)</code> to allocate", [0]))).toEqual([[`Use \`p =\` ${blank} (name)\`(4)\` to allocate`, expect.stringContaining('<mark class="cloze">`malloc`</mark>')]])
  expect(sides(cloze("<pre>if x:\n  y\n{{c1::else}}:\n  z</pre>", [0]))[0][0]).toBe(`\`if x:\`\n\`  y\`\n${blank}\`:\`\n\`  z\``)
  // Python without its indent is another program.
  const python = cloze('<pre><code><span class="k">def</span> f(x):\n    {{c1::<span class="k">return</span>}} x\n\n<span>    </span>{{c2::pass}} {{c2::now}}</code></pre>', [0, 1])
  expect(python.files["Anki/Default.md"]).toContain("- `def f(x):`\n  `    `{{c1::`return`}}` x`\n  `    `{{c2::`pass`}} {{c2::`now`}} ^")
  const br = cloze("<code>a =<br>&nbsp;&nbsp;b + {{c1::c}}<br>&nbsp;&nbsp;{{c1::d}}</code>", [0])
  expect(br.files["Anki/Default.md"]).toContain("- `a =`\n  `  b +` {{c1::`c`}}\n  `  `{{c1::`d`}} ^")
  const nested = cloze("{{c1::a {{c2::b::hint}} c {{c3::d}}}} e {{c4::f}}", [0, 1, 2, 3])
  expect(nested.files["Anki/Default.md"]).toContain("- {{c1::a b c d}} e {{c4::f}} ^")
  expect(nested.plan.warnings).toEqual([expect.stringMatching(/^2 cards have no question/)])
})

it("reads a very long word quickly", () => {
  const dna = "ACGT".repeat(80_000)
  expect(only({ fields: ["gene", dna] })).toEqual(["gene", dna])
  expect(only({ fields: [dna, "gene"] })).toEqual([dna, "gene"])
})

it("reads a cloze with a large image in it", () => {
  const image = `data:image/png;base64,${"A".repeat(12_000_000)}`
  expect(convertNote({ id: "x", model: { name: "Cloze", type: 1, flds: [{ name: "Text", ord: 0 }], tmpls: [{ ord: 0, qfmt: "{{cloze:Text}}", afmt: "{{cloze:Text}}" }] }, values: [`x {{c1::<img src="${image}">}}`], tags: [], deck: "", ords: [0], embed: () => "" }).lines[0]).toHaveLength(image.length + 20)
})

it("makes one card of each card of a note type with its own templates", () => {
  const word = ["Haus", "[sound:haus.mp3]", "house", "Das Haus :: neu", "book 1"]
  const { cards, files, plan } = imported([{ model: "Vocabulary", fields: word, ords: [0, 1], tags: " german::a1 noun " }], { media: { "haus.mp3": "mp3" }, reviews: [{ id: 5, cid: 10001 }] })
  expect(cards.map((c) => [c.front, c.back])).toEqual([
    ["Haus\n![[Anki/media/haus.mp3]]", "house\nDas Haus :: neu"],
    ["house", "Haus"],
  ])
  expect(files["Anki/Default.md"]).toContain("  - Source: book 1\n  - #german/a1 #noun\n")
  expect(plan.reviews.map((r) => r.key)).toEqual([cards[1].key])
})

it("keeps the fields that no card of the note shows below it", () => {
  const kanji = (ords: number[]) => imported([{ model: "Kanji", fields: ["\u6c34", "mizu", "water", "\u6c34\u3092\u98f2\u3080"], ords }]).files["Anki/Default.md"]
  expect(kanji([0])).toMatch(/^- \u6c34 >> water \^\S+\n {2}- Reading: mizu\n {2}- Example: \u6c34\u3092\u98f2\u3080\n$/m)
  expect(kanji([0, 1])).toMatch(/^- \u6c34 >> water \^\S+\n- \u6c34\u3092\u98f2\u3080 >> \u6c34 \^\S+\n {2}- Reading: mizu\n$/m)
  expect(kanji([])).toMatch(/^- \u6c34 \^\S+\n {2}- Reading: mizu\n {2}- Meaning: water\n {2}- Example: \u6c34\u3092\u98f2\u3080\n$/m)
})

it("asks a note in both directions only if Anki does", () => {
  const both = imported([{ model: "Reversed", fields: ["a", "b"], ords: [0, 1] }])
  expect(both.files["Anki/Default.md"]).toMatch(/- a <> b \^/)
  expect(sides(imported([{ model: "Optional reversed", fields: ["a", "b", ""], ords: [0] }]))).toEqual([["a", "b"]])
  expect(sides(imported([{ model: "Optional reversed", fields: ["a", "b", "y"], ords: [0, 1] }]))).toEqual([["a", "b"], ["b", "a"]])
})

it("keeps clozes with hints, in formulas and over several lines", () => {
  const cloze = (text: string, ords: number[]) => imported([{ model: "Cloze", fields: [text, "more"], ords }])
  const blank = '<mark class="cloze">[…]</mark>'
  expect(cloze("{{c1::Paris::city}} is in<div>{{c2::France}}</div>", [0, 1]).cards.map((c) => [c.variant, c.front])).toEqual([
    ["c1", `${blank} (city) is in\nFrance`],
    ["c2", `Paris (city) is in\n${blank}`],
  ])
  expect(sides(cloze("\\(a = {{c1::b}} + c\\)", [0]))[0][0]).toBe(`$a =$${blank}$+ c$`)
  expect(sides(cloze("\\(\\frac{ {{c1::b}} }{2}\\)", [0]))[0][1]).toBe('<mark class="cloze">$\\frac{ b }{2}$</mark>')
  expect(cloze("{{c1::a}}", [0]).files["Anki/Default.md"]).toMatch(/\n {2}- more\n$/)
})

it("keeps the cards of notes apart whose short ids are the same", () => {
  // The SHA-1 of both numbers starts with aec0f8.
  const { cards } = imported([{ id: 2858, fields: ["a", "1"] }, { id: 5244, fields: ["b", "2"] }])
  // The first one keeps the id that earlier imports gave it, the second one gets more digits of its own.
  expect(cards.map((c) => c.key)).toEqual(["g-aec0f8:f", "g-aec0f891:f"])
})

it("puts decks and media under names that every system has, one file each", () => {
  const { plan } = imported(
    [
      { fields: ["a", '<img src="caf%C3%A9.png"><img src="../x.png">'], deck: "Bio::Cell/Wall?" },
      { fields: ["b", "2"], deck: "bio::cell-wall-" },
      { fields: ["c", "3"], deck: ".hidden" },
      { fields: ["d", '<img src="gone.png">'], deck: "CON" },
    ],
    { media: { "café.png": "1", "../x.png": "2", "a:b.png": "3" } },
  )
  expect(plan.files.map((f) => f.path)).toEqual(["Anki/media/café.png", "Anki/media/-.-x.png", "Anki/media/a-b.png", "Anki/Bio/Cell-Wall-.md", "Anki/bio/cell-wall- (2).md", "Anki/-hidden.md", "Anki/CON-.md"])
  expect(plan.files[3].content).toContain("![[Anki/media/café.png]]![[Anki/media/-.-x.png]]")
  expect(plan.warnings).toEqual([expect.stringContaining("gone.png")])
})

it("says which cards change by the import", () => {
  const { plan } = imported([{ fields: ["a", "1"] }, { fields: ["b", ""] }, { fields: ["c", "3"] }], {
    reviews: [{ id: 5, cid: 10000 }],
    card: (cid) => ({ reps: cid === 10010 ? 0 : 2, queue: cid === 10020 ? -1 : 2 }),
  })
  expect(plan.warnings).toEqual([expect.stringMatching(/^1 cards have no question/), expect.stringMatching(/^1 cards are suspended/), expect.stringMatching(/^1 cards start again/)])
  expect(plan.files[0].content).toMatch(/- b \^/)
})

it("puts the cards of a filtered deck into their own deck", () => {
  const { plan } = imported([{ fields: ["a", "1"], deck: "Cram" }, { fields: ["b", "2"], deck: "Bio" }], { card: (cid) => (cid === 10000 ? { odid: 3 } : {}) })
  expect(plan.files.map((f) => f.path)).toEqual(["Anki/Bio.md"])
})

it("explains what to do with a package of the new format", () => {
  const old = apkg([{ fields: ["Please update to the latest Anki version, then import the .colpkg/.apkg file again.", ""] }])
  const both = zipSync({ "collection.anki2": old, "collection.anki21b": strToU8("zstd"), media: strToU8("zstd") })
  expect(() => importApkg(both)).toThrow("Support older Anki versions")
})

it("keeps the reviews of a card when its note gets another one before it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-again-"))
  const vault = await Vault.open(dir)
  try {
    for (const ords of [[1], [0, 1]]) {
      const opts = { folder: "Anki", log: vault.reviewEntries() }
      await applyPlan(vault, importApkg(apkg([{ model: "Vocabulary", fields: ["Haus", "", "house", "", ""], ords }], { reviews: ords.map((ord) => ({ id: ord + 1, cid: 10000 + ord })) }), opts))
    }
    expect(vault.cards().map((c) => [c.front, vault.state(c.key)?.history.map((h) => h.ts)])).toEqual([["house", [2]], ["Haus", [1]], ["house", [2]]])
  } finally {
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it("takes over the reviews of a second card that an earlier version imported", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-again-"))
  mkdirSync(join(dir, "Anki"))
  mkdirSync(join(dir, ".fermate"))
  writeFileSync(join(dir, "Anki/Default.md"), "# Default\n\n- Haus <> house ^g-e3cbba\n")
  const review = (id: string, key: string, time: number, src: string) => `${JSON.stringify({ id, key, rating: 3, ts: new Date(time).toISOString(), ms: 1000, src })}\n`
  writeFileSync(join(dir, ".fermate/reviews.jsonl"), review("apkg-1", "g-e3cbba:f", 1, "anki") + review("apkg-2", "g-e3cbba:b", 2, "anki") + review("r-app", "g-e3cbba:b", 3, "web"))
  const vault = await Vault.open(dir)
  const apply = () => {
    const opts = { folder: "Anki", log: vault.reviewEntries() }
    return applyPlan(vault, importApkg(apkg([{ model: "Vocabulary", fields: ["Haus", "", "house", "my house", ""], ords: [0, 1] }], { reviews: [{ id: 1, cid: 10000 }, { id: 2, cid: 10001 }, { id: 4, cid: 10001 }] }), opts))
  }
  try {
    const times = () => ["g-e3cbba:f", "g-e3cbba:b", "g-e3cbba-2:f"].map((key) => vault.state(key)?.history.map((h) => h.ts))
    await apply()
    expect(times()).toEqual([[1], [2, 3], [2, 3, 4]])
    expect((await apply()).reviews).toBe(0)
    expect(times()).toEqual([[1], [2, 3], [2, 3, 4]])
  } finally {
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it("keeps the reviews of cards that an earlier version imported", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-again-"))
  mkdirSync(join(dir, "Anki"))
  mkdirSync(join(dir, ".fermate"))
  const before = "Anki/Default.md"
  const keys = ["g-e3cbba:f", "g-dd0190:f", "g-dd0190:b", "g-a5b1d7:c1", "g-a5b1d7:c2"]
  writeFileSync(join(dir, before), "# Default\n\n- a >> 1 2 ^g-e3cbba\n- b <> c ^g-dd0190\n- {{c1::d}} {{c2::e}} ^g-a5b1d7\n")
  writeFileSync(join(dir, ".fermate/reviews.jsonl"), keys.map((key, i) => `${JSON.stringify({ id: `apkg-${i + 1}`, key, rating: 3, ts: new Date(i + 1).toISOString(), ms: 1000, src: "anki" })}\n`).join(""))
  const { plan } = imported(
    [
      { fields: ["a", "1<br>2"] },
      { model: "Reversed", fields: ["b", "c"], ords: [0, 1] },
      { model: "Cloze", fields: ["{{c1::d}} {{c2::e}}", ""], ords: [0, 1] },
    ],
    { reviews: [10000, 10010, 10011, 10020, 10021].map((cid, i) => ({ id: i + 1, cid })) },
  )
  let vault = await Vault.open(dir)
  try {
    const { reviews, renamed } = await applyPlan(vault, plan)
    expect([reviews, renamed.length]).toEqual([0, 1])
    await vault.close()
    rmSync(join(dir, before))
    vault = await Vault.open(dir)
    expect(vault.cards().map((c) => [c.key, vault.state(c.key)?.history.length])).toEqual(keys.map((key) => [key, 1]))
  } finally {
    await vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
