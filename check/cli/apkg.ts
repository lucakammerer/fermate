import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

const { zipSync, strToU8 } = createRequire(join(process.cwd(), "packages/anki/package.json"))("fflate") as { zipSync: (files: Record<string, Uint8Array>) => Uint8Array; strToU8: (s: string) => Uint8Array }

export interface Model {
  type: number
  fields: string[]
  templates: { qfmt: string; afmt: string }[]
}
export interface Note {
  id: number
  model: string
  fields: string[]
  ords: number[]
  deck?: string
  tags?: string
}
export const ANSWER = "{{FrontSide}}\n\n<hr id=answer>\n\n"
export const MODELS: Record<string, Model> = {
  Basic: { type: 0, fields: ["Front", "Back"], templates: [{ qfmt: "{{Front}}", afmt: `${ANSWER}{{Back}}` }] },
  Reversed: { type: 0, fields: ["Front", "Back"], templates: [{ qfmt: "{{Front}}", afmt: `${ANSWER}{{Back}}` }, { qfmt: "{{Back}}", afmt: `${ANSWER}{{Front}}` }] },
  Typed: { type: 0, fields: ["Front", "Back"], templates: [{ qfmt: "{{Front}}<br>{{type:Back}}", afmt: `${ANSWER}{{type:Back}}` }] },
  Cloze: { type: 1, fields: ["Text", "Back Extra"], templates: [{ qfmt: "{{cloze:Text}}", afmt: "{{cloze:Text}}<br>\n{{Back Extra}}" }] },
  Vocabulary: { type: 0, fields: ["Word", "Sound", "Meaning", "Example"], templates: [{ qfmt: "{{Word}}{{Sound}}", afmt: `${ANSWER}{{Meaning}}{{#Example}}<br>{{Example}}{{/Example}}` }, { qfmt: "{{Meaning}}", afmt: `${ANSWER}{{Word}}` }] },
  Picture: { type: 0, fields: ["Word", "Picture", "Meaning"], templates: [{ qfmt: "{{#Picture}}{{Picture}}{{/Picture}}", afmt: `${ANSWER}{{Word}}` }, { qfmt: "{{Word}}", afmt: `${ANSWER}{{Meaning}}` }] },
}

/** A package as Anki writes it for older versions. Each card has one review, `9 * 10^12 + its id`, or none. */
export function apkg(notes: Note[], { models = MODELS, media = {}, reviews = true }: { models?: Record<string, Model>; media?: Record<string, string>; reviews?: boolean | ((cid: number) => number) } = {}): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "zz-apkg-"))
  const db = new DatabaseSync(join(dir, "c.db"))
  try {
    db.exec(`CREATE TABLE col (models text, decks text);
      CREATE TABLE notes (id integer primary key, mid integer, tags text, flds text);
      CREATE TABLE cards (id integer primary key, nid integer, did integer, ord integer, queue integer, reps integer, odid integer);
      CREATE TABLE revlog (id integer primary key, cid integer, ease integer, time integer, type integer); BEGIN;`)
    const names = Object.keys(models)
    const json = names.map((name, i) => [i + 1, { name, type: models[name].type, flds: models[name].fields.map((f, ord) => ({ name: f, ord })), tmpls: models[name].templates.map((t, ord) => ({ name: `Card ${ord + 1}`, ord, ...t })) }])
    const decks = [...new Set(["Default", ...notes.map((n) => n.deck ?? "Default")])]
    db.prepare("INSERT INTO col VALUES (?, ?)").run(JSON.stringify(Object.fromEntries(json)), JSON.stringify(Object.fromEntries(decks.map((name, i) => [i + 1, { name }]))))
    const note = db.prepare("INSERT INTO notes VALUES (?, ?, ?, ?)")
    const card = db.prepare("INSERT INTO cards VALUES (?, ?, ?, ?, 2, 1, 0)")
    const rev = db.prepare("INSERT INTO revlog VALUES (?, ?, 3, 1000, 1)")
    for (const n of notes) {
      note.run(n.id, names.indexOf(n.model) + 1, n.tags ?? "", n.fields.join("\x1f"))
      for (const ord of n.ords) {
        const cid = n.id * 10 + ord
        card.run(cid, n.id, decks.indexOf(n.deck ?? "Default") + 1, ord)
        const count = typeof reviews === "function" ? reviews(cid) : reviews ? 1 : 0
        for (let i = 0; i < count; i++) rev.run(1_600_000_000_000 + cid * 10 + i, cid)
      }
    }
    db.exec("COMMIT")
    db.close()
    const files = Object.entries(media)
    return zipSync({
      "collection.anki21": new Uint8Array(readFileSync(join(dir, "c.db"))),
      media: strToU8(JSON.stringify(Object.fromEntries(files.map(([name], i) => [i, name])))),
      ...Object.fromEntries(files.map(([, content], i) => [`${i}`, strToU8(content)])),
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
