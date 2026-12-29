import { mkdtempSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"

const { zipSync, strToU8 } = createRequire(join(resolve(process.argv[3]), "packages/anki/package.json"))("fflate")

/** Four note types with reviews: the first card of each note 4, the second 2. */
export function apkg() {
  const file = join(mkdtempSync(join(tmpdir(), "zz-make-")), "c.db")
  const db = new DatabaseSync(file)
  const answer = "{{FrontSide}}<hr id=answer>"
  const model = (name, type, fields, templates) => ({ name, type, flds: fields.map((name, ord) => ({ name, ord })), tmpls: templates.map(([qfmt, afmt], ord) => ({ name: `Card ${ord + 1}`, ord, qfmt, afmt })) })
  const models = {
    1: model("Basic", 0, ["Front", "Back"], [["{{Front}}", `${answer}{{Back}}`]]),
    2: model("Reversed", 0, ["Front", "Back"], [["{{Front}}", `${answer}{{Back}}`], ["{{Back}}", `${answer}{{Front}}`]]),
    3: model("Vocabulary", 0, ["Word", "Meaning", "Example"], [["{{Word}}", `${answer}{{Meaning}}<br>{{Example}}`], ["{{Meaning}}", `${answer}{{Word}}`]]),
    4: model("Cloze", 1, ["Text", "Extra"], [["{{cloze:Text}}", "{{cloze:Text}}<br>{{Extra}}"]]),
  }
  db.exec(`CREATE TABLE col (models text, decks text);
    CREATE TABLE notes (id integer primary key, mid integer, tags text, flds text);
    CREATE TABLE cards (id integer primary key, nid integer, did integer, ord integer, queue integer, reps integer, odid integer);
    CREATE TABLE revlog (id integer primary key, cid integer, ease integer, time integer, type integer);`)
  db.prepare("INSERT INTO col VALUES (?, ?)").run(JSON.stringify(models), JSON.stringify({ 1: { name: "Bio" } }))
  const notes = [[1, ["one", "1"], [0]], [2, ["zwei", "two"], [0, 1]], [3, ["Haus", "house", "Das Haus"], [0, 1]], [4, ["{{c1::a}} and {{c2::b}}", ""], [0, 1]], [3, ["Hund", "dog", ""], [1]]]
  let rev = 1_700_000_000_000
  notes.forEach(([mid, fields, ords], i) => {
    const id = 500 + i
    db.prepare("INSERT INTO notes VALUES (?, ?, '', ?)").run(id, mid, fields.join("\x1f"))
    for (const ord of ords) {
      db.prepare("INSERT INTO cards VALUES (?, ?, 1, ?, 2, 4, 0)").run(id * 10 + ord, id, ord)
      for (let j = ord ? 2 : 4; j > 0; j--) db.prepare("INSERT INTO revlog VALUES (?, ?, 3, 9, 1)").run((rev += 86_400_000 / 4), id * 10 + ord)
    }
  })
  db.close()
  return zipSync({ "collection.anki2": new Uint8Array(readFileSync(file)), media: strToU8("{}") })
}
