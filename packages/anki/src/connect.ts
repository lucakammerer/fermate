import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { type CardRow, EncodingError, type Grade4, type Review, State, dayKey, findDelimiter, hasCloze, startOfDay } from "@gyrus/core"
import { type Vault, atomicWrite, sha1 } from "@gyrus/core/node"
import { fromAnkiHtml, toAnkiHtml } from "./html"

const MODEL = "Gyrus"
const MUTATING = new Set(["addNote", "addNotes", "updateNoteFields", "changeDeck", "deleteNotes", "createDeck", "createModel", "setDueDate"])

export class AnkiConnect {
  calls: string[] = []
  constructor(readonly url = "http://127.0.0.1:8765") {}

  async call<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
    this.calls.push(action)
    const res = await fetch(this.url, { method: "POST", body: JSON.stringify({ action, version: 6, params }) })
    const body = (await res.json()) as { result: T; error: string | null }
    if (body.error) throw new Error(`AnkiConnect ${action}: ${body.error}`)
    return body.result
  }

  get mutations(): string[] {
    return this.calls.filter((c) => MUTATING.has(c))
  }
}

interface NoteState {
  noteId: number
  hash: string
  front: string
  back: string
  deck: string
  model: string
  due?: string
  pulled?: boolean
}

interface SyncState {
  notes: Record<string, NoteState>
  reviews: Record<string, number>
}

interface NoteInfo {
  noteId: number
  modelName: string
  fields: Record<string, { value: string; order: number }>
  cards: number[]
}

export interface SyncReport {
  added: number
  updated: number
  deleted: number
  pulledEdits: number
  pulledNotes: number
  pulledReviews: number
  dueUpdates: number
  conflicts: string[]
  skipped: string[]
}

const DAY = 86_400_000

function fields(n: NoteInfo): string[] {
  return Object.values(n.fields)
    .sort((a, b) => a.order - b.order)
    .map((f) => f.value)
}

export async function syncAnki(vault: Vault, opts: { url?: string; deck?: string; inbox?: string; client?: AnkiConnect } = {}): Promise<SyncReport> {
  const anki = opts.client ?? new AnkiConnect(opts.url)
  const root = opts.deck ?? "Gyrus"
  const inbox = opts.inbox ?? "Anki Inbox.md"
  const file = join(vault.dir, "anki.json")
  const state: SyncState = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { notes: {}, reviews: {} }
  const before = JSON.stringify(state)
  const report: SyncReport = { added: 0, updated: 0, deleted: 0, pulledEdits: 0, pulledNotes: 0, pulledReviews: 0, dueUpdates: 0, conflicts: [], skipped: [] }

  const missing = new Map<string, string[]>()
  for (const c of vault.cards()) if (!c.blockId) missing.set(c.path, [...(missing.get(c.path) ?? []), c.tempId])
  const skip = (e: unknown) => {
    if (!(e instanceof EncodingError)) throw e
    report.skipped.push(e.message)
  }
  for (const [path, temps] of missing) await vault.ensureIds(path, temps).catch(skip)

  const titleOf = (c: CardRow) => vault.courses.find((x) => x.id === c.course)?.title
  const deckFor = (c: CardRow) => {
    const t = titleOf(c)
    return t ? `${root}::${t}` : (state.notes[c.key]?.deck ?? root)
  }
  const render = (c: CardRow) => {
    const front = toAnkiHtml(c.front)
    const back = toAnkiHtml(c.back)
    const deck = deckFor(c)
    return { front, back, deck, hash: sha1(`${front}\x1f${back}\x1f${deck}`) }
  }

  const decks = await anki.call<string[]>("deckNames")
  const models = await anki.call<string[]>("modelNames")
  if (!models.includes(MODEL)) {
    await anki.call("createModel", {
      modelName: MODEL,
      inOrderFields: ["Front", "Back", "Key", "Source"],
      css: ".card { font-family: Arial, sans-serif; font-size: 22px; text-align: left; color: #1d2326; background: #e4e7e5; } mark.cloze { background: none; color: #f25c05; font-weight: bold; }",
      cardTemplates: [{ Name: "Card 1", Front: "{{Front}}", Back: '{{FrontSide}}<hr id="answer">{{Back}}' }],
    })
  }

  const mappedIds = Object.values(state.notes).map((n) => n.noteId)
  const infos = new Map<number, NoteInfo>()
  if (mappedIds.length) for (const n of await anki.call<(NoteInfo | Record<string, never>)[]>("notesInfo", { notes: mappedIds })) if ("noteId" in n) infos.set(n.noteId, n as NoteInfo)

  for (const [key, ns] of Object.entries(state.notes)) {
    const info = infos.get(ns.noteId)
    const card = vault.cardByKey(key)
    if (!info || !card) continue
    const [front, back] = fields(info)
    if (front === ns.front && back === ns.back) continue
    if (render(card).hash !== ns.hash) {
      report.conflicts.push(key)
      continue
    }
    const block = readBlock(vault, card)
    const delim = findDelimiter(block)
    const simple = card.variant === "f" && (card.kind === "basic" || card.kind === "concept") && delim && delim.delim.length === 2 && ns.model === MODEL && block.slice(delim.index + 2).trim() !== ""
    if (!simple || !delim) {
      report.skipped.push(`${key}: only single-line forward cards can be edited from Anki`)
      Object.assign(ns, { front, back })
      continue
    }
    const edited = await vault.updateBlock(card.blockId!, `${fromAnkiHtml(front).replace(/\n/g, " ")} ${delim.delim} ${fromAnkiHtml(back).replace(/\n/g, " ")}`).catch(skip)
    if (!edited) continue
    const fresh = vault.cardByKey(key)
    if (fresh) Object.assign(ns, { front, back, hash: render(fresh).hash })
    report.pulledEdits++
  }

  const cards = vault.cards().filter((c) => c.blockId)
  const live = new Set(cards.map((c) => c.key))
  const need = new Set<string>([root, ...cards.map(deckFor)])
  for (const d of need) if (!decks.includes(d)) await anki.call("createDeck", { deck: d })

  const stale = Object.entries(state.notes).filter(([k, n]) => !live.has(k) && n.model === MODEL && !n.pulled)
  if (stale.length) {
    await anki.call("deleteNotes", { notes: stale.map(([, n]) => n.noteId) })
    for (const [k] of stale) delete state.notes[k]
    report.deleted += stale.length
  }

  const toAdd: { card: CardRow; r: ReturnType<typeof render> }[] = []
  for (const card of cards) {
    const r = render(card)
    const ns = state.notes[card.key]
    const info = ns && infos.get(ns.noteId)
    if (ns && info) {
      if (ns.hash === r.hash) continue
      if (ns.model === MODEL) {
        if (r.front !== ns.front || r.back !== ns.back) await anki.call("updateNoteFields", { note: { id: ns.noteId, fields: { Front: r.front, Back: r.back } } })
        if (r.deck !== ns.deck) await anki.call("changeDeck", { cards: info.cards, deck: r.deck })
        report.updated++
      }
      Object.assign(ns, { hash: r.hash, front: r.front, back: r.back, deck: r.deck })
      continue
    }
    const found = await anki.call<number[]>("findNotes", { query: `"note:${MODEL}" "Key:${card.key}"` })
    if (found.length) {
      state.notes[card.key] = { noteId: found[0], hash: "", front: "", back: "", deck: "", model: MODEL }
      await anki.call("updateNoteFields", { note: { id: found[0], fields: { Front: r.front, Back: r.back } } })
      Object.assign(state.notes[card.key], { hash: r.hash, front: r.front, back: r.back, deck: r.deck })
      report.updated++
      continue
    }
    toAdd.push({ card, r })
  }
  if (toAdd.length) {
    const ids = await anki.call<(number | null)[]>("addNotes", {
      notes: toAdd.map(({ card, r }) => ({
        deckName: r.deck,
        modelName: MODEL,
        fields: { Front: r.front, Back: r.back, Key: card.key, Source: `${card.path}#^${card.blockId}` },
        tags: ["gyrus"],
        options: { allowDuplicate: true },
      })),
    })
    ids.forEach((id, i) => {
      if (id === null) return report.skipped.push(`${toAdd[i].card.key}: Anki rejected the note`)
      const { card, r } = toAdd[i]
      state.notes[card.key] = { noteId: id, hash: r.hash, front: r.front, back: r.back, deck: r.deck, model: MODEL }
      report.added++
    })
  }

  const known = new Set(Object.values(state.notes).map((n) => n.noteId))
  const inDeck = await anki.call<number[]>("findNotes", { query: `"deck:${root}"` })
  const foreign = inDeck.filter((id) => !known.has(id))
  if (foreign.length) {
    const lines: string[] = []
    const pending: { key: string; info: NoteInfo; deck: string }[] = []
    const cardDecks = new Map<number, string>()
    const firstCards = (await anki.call<NoteInfo[]>("notesInfo", { notes: foreign })).filter((n) => n.noteId)
    for (const c of await anki.call<{ cardId: number; deckName: string }[]>("cardsInfo", { cards: firstCards.map((n) => n.cards[0]) })) cardDecks.set(c.cardId, c.deckName)
    for (const info of firstCards) {
      const [f, b] = fields(info)
      if (!f || (info.modelName === MODEL && info.fields.Key?.value)) continue
      const id = `g-${sha1(String(info.noteId)).slice(0, 6)}`
      const front = fromAnkiHtml(f).replace(/\n/g, " ")
      const back = fromAnkiHtml(b ?? "").replace(/\n/g, " ")
      const plain = (t: string) => (findDelimiter(t) || hasCloze(t) ? `\`${t.replace(/`/g, "'")}\`` : t)
      const clean = back && !findDelimiter(front) && !hasCloze(front)
      lines.push(clean ? `- ${front} >> ${back} ^${id}` : `- ${plain(front)} ^${id}${back ? `\n  - ${plain(back)}` : ""}`)
      pending.push({ key: `${id}:f`, info, deck: cardDecks.get(info.cards[0]) ?? root })
    }
    if (lines.length) {
      const exists = vault.files().some((x) => x.path === inbox)
      await vault.append(inbox, `${exists ? "" : "# Anki Inbox\n\nCards created in Anki. Move them into your notes whenever you like.\n\n"}${lines.join("\n")}`)
      for (const p of pending) {
        const [f, b] = fields(p.info)
        const card = vault.cardByKey(p.key)
        if (p.info.modelName === MODEL) await anki.call("updateNoteFields", { note: { id: p.info.noteId, fields: { Key: p.key } } })
        state.notes[p.key] = { noteId: p.info.noteId, hash: card ? sha1(`${toAnkiHtml(card.front)}\x1f${toAnkiHtml(card.back)}\x1f${p.deck}`) : "", front: f, back: b ?? "", deck: p.deck, model: p.info.modelName, pulled: true }
        if (!card) report.skipped.push(`${p.key}: the Anki note does not form a card in Markdown, check ${inbox}`)
        report.pulledNotes++
      }
    }
  }

  const byNote = new Map(Object.entries(state.notes).map(([k, n]) => [n.noteId, k]))
  const reviews: Review[] = []
  for (const deck of (await anki.call<string[]>("deckNames")).filter((d) => d === root || d.startsWith(`${root}::`))) {
    const rows = await anki.call<number[][]>("cardReviews", { deck, startID: (state.reviews[deck] ?? 0) + 1 })
    if (!rows.length) continue
    const notes = new Map<number, number>()
    for (const c of await anki.call<{ cardId: number; note: number }[]>("cardsInfo", { cards: [...new Set(rows.map((r) => r[1]))] })) notes.set(c.cardId, c.note)
    for (const [id, cid, , ease, , , , time, type] of rows) {
      const key = byNote.get(notes.get(cid) ?? -1)
      if (key && ease >= 1 && ease <= 4 && type <= 2) reviews.push({ id: `anki-${id}`, key, rating: ease as Grade4, ts: new Date(id).toISOString(), ms: time, src: "anki" })
    }
    state.reviews[deck] = rows.reduce((m, r) => Math.max(m, r[0]), state.reviews[deck] ?? 0)
  }
  report.pulledReviews = vault.importReviews(reviews)

  const today = startOfDay(vault.now()).getTime()
  const groups = new Map<number, number[]>()
  const cardIds = async (noteId: number) => infos.get(noteId)?.cards ?? (await anki.call<NoteInfo[]>("notesInfo", { notes: [noteId] }))[0]?.cards ?? []
  for (const [key, ns] of Object.entries(state.notes)) {
    const s = vault.state(key)
    if (!s || s.card.state === State.New) continue
    const due = dayKey(s.card.due)
    if (ns.due === due) continue
    const days = Math.max(0, Math.round((startOfDay(s.card.due).getTime() - today) / DAY))
    groups.set(days, [...(groups.get(days) ?? []), ...(await cardIds(ns.noteId))])
    ns.due = due
    report.dueUpdates++
  }
  for (const [days, ids] of groups) if (ids.length) await anki.call("setDueDate", { cards: ids, days: String(days) })

  if (JSON.stringify(state) !== before) atomicWrite(file, JSON.stringify(state, null, 1))
  return report
}

function readBlock(vault: Vault, card: CardRow): string {
  const line = vault.read(card.path).content.split(/\r?\n/)[card.line] ?? ""
  return line.replace(/^\s*([-*+]|\d+[.)])\s+/, "").replace(/\s\^[\w-]+\s*$/, "")
}
