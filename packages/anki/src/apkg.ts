import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { APP_NAME, Files, type Grade4, type LogEntry, type Review, State, isUndo, literal, startOfDay, undoneIds } from "@fermate/core"
import { type ImportPlan, type Vault, emptyPlan, sha1 } from "@fermate/core/node"
import { strToU8, unzipSync, zipSync } from "fflate"
import { ANKI_NAMES } from "./connect"
import { type Model, convertNote } from "./foreign"
import { fromAnkiHtml, toAnkiHtml } from "./html"

const idOf = (s: string) => parseInt(sha1(s).slice(0, 12), 16)
const strip = (html: string) => html.replace(/<[^>]+>/g, "").trim()
const MODEL_ID = 1_700_000_000_001

const SCHEMA = `
CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);
CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null);
CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
CREATE INDEX ix_notes_usn on notes (usn);
CREATE INDEX ix_cards_usn on cards (usn);
CREATE INDEX ix_revlog_usn on revlog (usn);
CREATE INDEX ix_cards_nid on cards (nid);
CREATE INDEX ix_cards_sched on cards (did, queue, due);
CREATE INDEX ix_revlog_cid on revlog (cid);
CREATE INDEX ix_notes_csum on notes (csum);
`

function deckJson(id: number, name: string, mod: number) {
  return { id, name, desc: "", mod, usn: -1, collapsed: false, browserCollapsed: false, newToday: [0, 0], revToday: [0, 0], lrnToday: [0, 0], timeToday: [0, 0], conf: 1, dyn: 0, extendNew: 10, extendRev: 50 }
}

const DCONF = {
  "1": {
    id: 1,
    name: "Default",
    mod: 0,
    usn: 0,
    maxTaken: 60,
    autoplay: true,
    timer: 0,
    replayq: true,
    dyn: false,
    new: { bury: false, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 0], order: 1, perDay: 20 },
    rev: { bury: false, ease4: 1.3, ivlFct: 1, maxIvl: 36500, perDay: 200, hardFactor: 1.2 },
    lapse: { delays: [10], leechAction: 1, leechFails: 8, minInt: 1, mult: 0 },
  },
}

function withTempDb<T>(fn: (db: DatabaseSync) => T, bytes: Uint8Array): T {
  const dir = mkdtempSync(join(tmpdir(), "fermate-apkg-"))
  const file = join(dir, "collection.anki2")
  writeFileSync(file, bytes)
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return fn(db)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

export function exportApkg(vault: Vault, opts: { course?: string; deck?: string } = {}): Uint8Array {
  const root = opts.deck ?? "Fermate"
  const now = vault.now()
  const crt = Math.floor(startOfDay(now).getTime() / 1000)
  const mod = now.getTime()
  const cards = vault.cards().filter((c) => opts.course === undefined || c.course === opts.course || c.course?.startsWith(`${opts.course}/`))
  const deckName = (course?: string) => {
    const t = vault.courses.find((x) => x.id === course)?.title
    return t ? `${root}::${t}` : root
  }
  const decks: Record<string, ReturnType<typeof deckJson>> = { "1": deckJson(1, "Default", mod) }
  for (const c of cards) {
    const name = deckName(c.course)
    const id = idOf(name)
    decks[id] = deckJson(id, name, mod)
  }
  const models = {
    [MODEL_ID]: {
      id: MODEL_ID,
      name: "Fermate",
      type: 0,
      mod: Math.floor(mod / 1000),
      usn: -1,
      sortf: 0,
      did: 1,
      tmpls: [{ name: "Card 1", ord: 0, qfmt: "{{Front}}", afmt: '{{FrontSide}}<hr id="answer">{{Back}}', did: null, bqfmt: "", bafmt: "" }],
      flds: ["Front", "Back", "Key", "Source"].map((name, ord) => ({ name, ord, sticky: false, rtl: false, font: "Arial", size: 20, media: [] })),
      css: ".card { font-family: Arial, sans-serif; font-size: 22px; text-align: left; } mark.cloze { background: none; color: #f25c05; font-weight: bold; }",
      latexPre: "\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n",
      latexPost: "\\end{document}",
      latexsvg: false,
      req: [[0, "any", [0]]],
      tags: [],
      vers: [],
    },
  }
  const conf = { activeDecks: [1], curDeck: 1, newSpread: 0, collapseTime: 1200, timeLim: 0, estTimes: true, dueCounts: true, curModel: String(MODEL_ID), nextPos: cards.length + 1, sortType: "noteFld", sortBackwards: false, addToCur: true }

  const dir = mkdtempSync(join(tmpdir(), "fermate-apkg-"))
  const file = join(dir, "collection.anki2")
  const db = new DatabaseSync(file)
  try {
    db.exec(SCHEMA)
    db.prepare("INSERT INTO col VALUES (1, ?, ?, ?, 11, 0, 0, 0, ?, ?, ?, ?, '{}')").run(crt, mod, mod, JSON.stringify(conf), JSON.stringify(models), JSON.stringify(decks), JSON.stringify(DCONF))
    const note = db.prepare("INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, ?, 0, '')")
    const card = db.prepare("INSERT INTO cards VALUES (?, ?, ?, 0, ?, -1, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, '')")
    const rev = db.prepare("INSERT INTO revlog VALUES (?, ?, -1, ?, 0, 0, 0, ?, ?)")
    const used = new Set<number>()
    let nid = mod
    cards.forEach((c, i) => {
      const front = toAnkiHtml(c.front)
      const back = toAnkiHtml(c.back)
      nid += 2
      const cid = nid + 1
      note.run(nid, sha1(c.key).slice(0, 10), MODEL_ID, Math.floor(mod / 1000), "fermate", [front, back, c.key, `${c.path}#^${c.blockId ?? ""}`].join("\x1f"), strip(front), parseInt(sha1(strip(front)).slice(0, 8), 16))
      const s = vault.state(c.key)
      const review = s && s.card.state === State.Review
      const days = review ? Math.max(0, Math.round((startOfDay(s.card.due).getTime() / 1000 - crt) / 86400)) : i
      card.run(cid, nid, idOf(deckName(c.course)), Math.floor(mod / 1000), review ? 2 : 0, review ? 2 : 0, days, review ? Math.max(1, s.card.scheduled_days) : 0, review ? 2500 : 0, s?.card.reps ?? 0, s?.card.lapses ?? 0)
      for (const h of s?.history ?? []) {
        let id = h.ts
        while (used.has(id)) id++
        used.add(id)
        rev.run(id, cid, h.rating, 0, h.before === State.Review ? 1 : h.before === State.Relearning ? 2 : 0)
      }
    })
  } finally {
    db.close()
  }
  const bytes = new Uint8Array(readFileSync(file))
  rmSync(dir, { recursive: true, force: true })
  return zipSync({ "collection.anki2": bytes, media: strToU8("{}") })
}

/** `log` has the reviews of the vault, as an earlier import can have given a card another key. */
export function importApkg(data: Uint8Array, opts: { folder?: string; log?: readonly LogEntry[] } = {}): ImportPlan {
  const folder = opts.folder ?? "Anki"
  const files = unzipSync(data)
  const plan = emptyPlan()
  // It also has a collection of the old format, with one note that says "Please update".
  if (files["collection.anki21b"]) throw new Error('This .apkg uses the new compressed format. Export it again in Anki with "Support older Anki versions" checked.')
  const collection = files["collection.anki21"] ?? files["collection.anki2"]
  if (!collection) throw new Error("Not an Anki package: no collection inside")
  const targets = new Files(folder)
  const media: Record<string, string> = files.media ? JSON.parse(new TextDecoder().decode(files.media)) : {}
  for (const [num, name] of Object.entries(media)) {
    if (!files[num]) continue
    targets.add(`media/${name}`, `media/${name.replace(/[\\/]/g, "-")}`)
    plan.files.push({ path: targets.path(`media/${name}`), content: files[num] })
  }
  const missingMedia = new Set<string>()
  const embed = (src: string) => {
    let name = src
    try {
      name = decodeURIComponent(src)
    } catch {
      // A name with a plain % is not encoded.
    }
    const found = [name, src].find((n) => targets.find(`media/${n}`))
    if (!found) missingMedia.add(name)
    return `![[${found ? targets.path(`media/${found}`) : name}]]`
  }

  withTempDb((db) => {
    const col = db.prepare("SELECT models, decks FROM col").get() as { models: string; decks: string }
    const models = JSON.parse(col.models) as Record<string, Model>
    const decks = JSON.parse(col.decks) as Record<string, { name: string }>
    if (Object.values(models).some((m) => m.name.includes("please update"))) plan.warnings.push("The package looks like a placeholder for a newer Anki format.")
    const notes = db.prepare("SELECT id, mid, tags, flds FROM notes ORDER BY id").all() as { id: number; mid: number; tags: string; flds: string }[]
    const cards = db.prepare("SELECT id, nid, iif(odid, odid, did) AS did, ord, queue, reps FROM cards ORDER BY id").all() as { id: number; nid: number; did: number; ord: number; queue: number; reps: number }[]
    const byNote = new Map<number, typeof cards>()
    for (const c of cards) byNote.set(c.nid, [...(byNote.get(c.nid) ?? []), c])

    const lines = new Map<string, string[]>()
    const keys = new Map<number, string>()
    const ids = new Set<string>()
    /** The cards that are not the first of their note. */
    const others: { key: string; before: string; ord: number }[] = []
    let withoutCard = 0
    const blocks = new Map<string, { file: string; index: number; variants: Set<string> }>()
    for (const n of notes) {
      const model = models[String(n.mid)]
      const own = byNote.get(n.id) ?? []
      const deck = decks[String(own[0]?.did)]?.name ?? "Default"
      if (!targets.find(deck)) targets.add(deck, `${deck.split("::").map((p) => p.replace(/[\\/]/g, "-") || "Untitled").join("/")}.md`)
      const file = targets.path(deck)
      const values = n.flds.split("\x1f")
      const named = Object.fromEntries((model?.flds ?? []).map((f) => [f.name, values[f.ord] ?? ""]))
      const ownKey = ANKI_NAMES.includes(model?.name ?? "") ? named.Key : undefined
      const keyId = ownKey?.split(":")[0]
      const id = keyId && !keyId.startsWith("h-") ? keyId : `g-${sha1(keyId ?? `${n.id}`).slice(0, 6)}`
      const list = lines.get(file) ?? [`# ${literal(deck.split("::").pop()!)}`, ""]
      lines.set(file, list)
      if (ownKey) {
        const variant = ownKey.split(":")[1]
        const known = blocks.get(id)
        for (const c of own) keys.set(c.id, `${id}:${variant}`)
        if (known) {
          known.variants.add(variant)
          if (known.variants.has("f") && known.variants.has("b")) list[known.index] = list[known.index].replace(" >> ", " <> ")
          continue
        }
        const back = fromAnkiHtml(named.Back ?? "")
        const text = variant.startsWith("c")
          ? `- ${back.replace(/<mark class="cloze">([\s\S]*?)<\/mark>/g, "{{$1}}")} ^${id}`
          : variant === "b"
            ? `- ${back.replace(/\n/g, " ")} <> ${fromAnkiHtml(named.Front ?? "").replace(/\n/g, " ")} ^${id}`
            : `- ${fromAnkiHtml(named.Front ?? "").replace(/\n/g, " ")} >> ${back.replace(/\n/g, " ")} ^${id}`
        blocks.set(id, { file, index: list.length, variants: new Set([variant]) })
        list.push(text)
        continue
      }
      // Six digits come twice in a few thousand notes, and the cards would share their reviews.
      let unique = id
      for (let length = 8; ids.has(unique); length += 2) unique = `g-${sha1(`${n.id}`).slice(0, length)}`
      ids.add(unique)
      const converted = convertNote({ id: unique, model, values, tags: n.tags.split(/\s+/).filter(Boolean), deck, ords: own.map((c) => c.ord).sort((a, b) => a - b), embed })
      list.push(...converted.lines)
      for (const c of own) {
        const key = converted.keys.get(c.ord)
        if (key) keys.set(c.id, key)
        else withoutCard++
        if (key && c.ord && model?.type !== 1) others.push({ key, before: key === `${unique}:b` ? `${unique}-2:f` : `${unique}:b`, ord: c.ord })
      }
    }
    for (const [file, list] of lines) plan.files.push({ path: file, content: `${list.join("\n")}\n` })

    const reviewed = new Set<number>()
    for (const r of db.prepare("SELECT id, cid, ease, time, type FROM revlog ORDER BY id").all() as { id: number; cid: number; ease: number; time: number; type: number }[]) {
      const key = keys.get(r.cid)
      if (!key || r.ease < 1 || r.ease > 4 || r.type > 2) continue
      reviewed.add(r.cid)
      plan.reviews.push({ id: `apkg-${r.id}`, key, rating: r.ease as Grade4, ts: new Date(r.id).toISOString(), ms: r.time, src: "anki" } satisfies Review)
    }

    const undone = undoneIds(opts.log ?? [])
    const known = new Map<string, Review[]>()
    for (const e of opts.log ?? []) if (!isUndo(e) && !undone.has(e.id)) known.set(e.key, [...(known.get(e.key) ?? []), e])
    const imported = new Map(plan.reviews.map((r) => [r.id, r.key]))
    for (const { key, before, ord } of others) {
      if (known.has(key)) continue
      // Reviews that are not from Anki were most likely of the second card.
      const own = known.get(before)?.filter((r) => (imported.has(r.id) ? imported.get(r.id) === key : ord === 1)) ?? []
      plan.reviews.push(...own.map((r) => ({ ...r, id: `${r.id}:${key}`, key })))
    }

    const warn = (count: number, text: string) => count && plan.warnings.push(`${count} ${text}`)
    warn(withoutCard, `cards have no question or no answer in ${APP_NAME}. Their text is imported.`)
    warn(cards.filter((c) => c.queue === -1).length, `cards are suspended in Anki. ${APP_NAME} asks them again.`)
    warn(cards.filter((c) => c.reps > 0 && keys.has(c.id) && !reviewed.has(c.id)).length, "cards start again as new, because the package has no log of their reviews.")
    warn(missingMedia.size, `files are used by cards but not in the package: ${[...missingMedia].slice(0, 5).join(", ")}`)
  }, collection)
  return plan
}
