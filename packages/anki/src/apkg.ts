import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { type Grade4, type Review, State, startOfDay } from "@gyrus/core"
import { type ImportPlan, type Vault, emptyPlan } from "@gyrus/core/node"
import { strToU8, unzipSync, zipSync } from "fflate"
import { clozeToGyrus, fromAnkiHtml, toAnkiHtml } from "./html"

const sha = (s: string) => createHash("sha1").update(s).digest("hex")
const idOf = (s: string) => parseInt(sha(s).slice(0, 12), 16)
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
  const dir = mkdtempSync(join(tmpdir(), "gyrus-apkg-"))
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
  const root = opts.deck ?? "Gyrus"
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
      name: "Gyrus",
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

  const dir = mkdtempSync(join(tmpdir(), "gyrus-apkg-"))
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
      note.run(nid, sha(c.key).slice(0, 10), MODEL_ID, Math.floor(mod / 1000), "gyrus", [front, back, c.key, `${c.path}#^${c.blockId ?? ""}`].join("\x1f"), strip(front), parseInt(sha(strip(front)).slice(0, 8), 16))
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

interface Model {
  name: string
  type: number
  flds: { name: string; ord: number }[]
  tmpls: unknown[]
}

export function importApkg(data: Uint8Array, opts: { folder?: string } = {}): ImportPlan {
  const folder = opts.folder ?? "Anki"
  const files = unzipSync(data)
  const plan = emptyPlan()
  const collection = files["collection.anki21"] ?? files["collection.anki2"]
  if (!collection) {
    if (files["collection.anki21b"]) throw new Error('This .apkg uses the new compressed format. Export it again in Anki with "Support older Anki versions" checked.')
    throw new Error("Not an Anki package: no collection inside")
  }
  const media: Record<string, string> = files.media ? JSON.parse(new TextDecoder().decode(files.media)) : {}
  for (const [num, name] of Object.entries(media)) if (files[num]) plan.files.push({ path: `${folder}/media/${name}`, content: files[num] })

  withTempDb((db) => {
    const col = db.prepare("SELECT models, decks FROM col").get() as { models: string; decks: string }
    const models = JSON.parse(col.models) as Record<string, Model>
    const decks = JSON.parse(col.decks) as Record<string, { name: string }>
    if (Object.values(models).some((m) => m.name.includes("please update"))) plan.warnings.push("The package looks like a placeholder for a newer Anki format.")
    const notes = db.prepare("SELECT id, mid, flds FROM notes ORDER BY id").all() as { id: number; mid: number; flds: string }[]
    const cards = db.prepare("SELECT id, nid, did, ord FROM cards ORDER BY id").all() as { id: number; nid: number; did: number; ord: number }[]
    const byNote = new Map<number, typeof cards>()
    for (const c of cards) byNote.set(c.nid, [...(byNote.get(c.nid) ?? []), c])

    const lines = new Map<string, string[]>()
    const keys = new Map<number, string>()
    const blocks = new Map<string, { file: string; index: number; variants: Set<string> }>()
    for (const n of notes) {
      const model = models[String(n.mid)]
      const own = byNote.get(n.id) ?? []
      const deck = decks[String(own[0]?.did)]?.name ?? "Default"
      const file = `${folder}/${deck.split("::").map((p) => p.replace(/[\\/:*?"<>|]/g, "-")).join("/")}.md`
      const values = n.flds.split("\x1f")
      const named = Object.fromEntries((model?.flds ?? []).map((f) => [f.name, values[f.ord] ?? ""]))
      const gyrusKey = model?.name === "Gyrus" ? named.Key : undefined
      const keyId = gyrusKey?.split(":")[0]
      const id = keyId && !keyId.startsWith("h-") ? keyId : `g-${sha(keyId ?? `${n.id}`).slice(0, 6)}`
      const list = lines.get(file) ?? [`# ${deck.split("::").pop()}`, ""]
      lines.set(file, list)
      if (gyrusKey) {
        const variant = gyrusKey.split(":")[1]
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
      if (model?.type === 1) {
        const extra = fromAnkiHtml(values[1] ?? "")
        list.push(`- ${clozeToGyrus(fromAnkiHtml(values[0] ?? "")).replace(/\n/g, " ")} ^${id}`, ...(extra ? [`  - ${extra.replace(/\n/g, " ")}`] : []))
        for (const c of own) keys.set(c.id, `${id}:c${c.ord + 1}`)
        continue
      }
      const both = (model?.tmpls.length ?? 1) > 1
      list.push(`- ${fromAnkiHtml(values[0] ?? "").replace(/\n/g, " ")} ${both ? "<>" : ">>"} ${fromAnkiHtml(values[1] ?? "").replace(/\n/g, " ")} ^${id}`)
      for (const c of own) keys.set(c.id, `${id}:${c.ord === 0 ? "f" : "b"}`)
    }
    for (const [file, list] of lines) plan.files.push({ path: file, content: `${list.join("\n")}\n` })

    for (const r of db.prepare("SELECT id, cid, ease, time, type FROM revlog ORDER BY id").all() as { id: number; cid: number; ease: number; time: number; type: number }[]) {
      const key = keys.get(r.cid)
      if (!key || r.ease < 1 || r.ease > 4 || r.type > 2) continue
      plan.reviews.push({ id: `apkg-${r.id}`, key, rating: r.ease as Grade4, ts: new Date(r.id).toISOString(), ms: r.time, src: "anki" } satisfies Review)
    }
  }, collection)
  return plan
}
