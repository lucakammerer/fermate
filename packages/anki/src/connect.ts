import { existsSync, readFileSync, readdirSync } from "node:fs"
import { basename, dirname, join, posix } from "node:path"
import { type CardRow, EncodingError, type Grade4, type Review, State, dayKey, findBlockById, findDelimiter, hasCloze, replaceBlockText, startOfDay } from "@fermate/core"
import { ConflictError, NotFoundError, REST, type Vault, atomicWrite, ifShared, ownFile, sha1 } from "@fermate/core/node"
import { fromAnkiHtml, toAnkiHtml } from "./html"

/** The note type and the root deck. A collection from when Fermate was called Gyrus keeps the old name. */
export const ANKI_NAMES = ["Fermate", "Gyrus"]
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
  /** The note in the vault, unless its folder may lack others. */
  path?: string
  /** When a sync first found the folder without the note. */
  missing?: number
  /** What could no longer be read when the card was gone. The card can be there. */
  unread?: string[]
}

interface SyncState {
  notes: Record<string, NoteState>
  reviews: Record<string, number>
  /** What the last sync could not read. */
  leftOut?: string[]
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
  /** Texts of Anki that differ from the ones in Fermate, which count. */
  conflicts: { key: string; front: string; back: string }[]
  skipped: string[]
}

const DAY = 86_400_000

function fields(n: NoteInfo): string[] {
  return Object.values(n.fields)
    .sort((a, b) => a.order - b.order)
    .map((f) => f.value)
}

const isPushed = (n: NoteInfo) => ANKI_NAMES.includes(n.modelName) && !!n.fields.Key?.value

export async function syncAnki(vault: Vault, opts: { url?: string; deck?: string; inbox?: string; client?: AnkiConnect } = {}): Promise<SyncReport> {
  const anki = opts.client ?? new AnkiConnect(opts.url)
  const inbox = opts.inbox ?? "Anki Inbox.md"
  const models = await anki.call<string[]>("modelNames")
  const MODEL = ANKI_NAMES.find((name) => models.includes(name)) ?? ANKI_NAMES[0]
  const root = opts.deck ?? MODEL
  const file = ownFile(vault.dir, "anki.json")
  const state: SyncState = JSON.parse(readFileSync(file, "utf8") || '{ "notes": {}, "reviews": {} }')
  const before = JSON.stringify(state)
  const report: SyncReport = { added: 0, updated: 0, deleted: 0, pulledEdits: 0, pulledNotes: 0, pulledReviews: 0, dueUpdates: 0, conflicts: [], skipped: [] }

  const missing = new Map<string, string[]>()
  for (const c of vault.cards()) if (!c.blockId) missing.set(c.path, [...(missing.get(c.path) ?? []), c.tempId])
  const skip = (e: unknown) => {
    if (!(e instanceof EncodingError || e instanceof ConflictError)) throw e
    report.skipped.push(e.message)
  }
  const conflict = (key: string, [front, back = ""]: string[]) => report.conflicts.push({ key, front: fromAnkiHtml(front), back: fromAnkiHtml(back) })
  for (const [path, temps] of missing) await vault.ensureIds(path, temps).catch(skip)
  // The vault may have been open for a while.
  await vault.sync()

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

  /** Cards with an edit in Anki whose notes another program changes right now. The next sync has both texts. */
  const waiting = new Set<string>()
  for (const [key, ns] of Object.entries(state.notes)) {
    const info = infos.get(ns.noteId)
    const card = vault.cardByKey(key)
    if (!info || !card) continue
    const [front, back] = fields(info)
    if (front === ns.front && back === ns.back) continue
    if (render(card).hash !== ns.hash) {
      conflict(key, [front, back])
      continue
    }
    const note = readNote(vault, card.path)
    if (!note) {
      waiting.add(key)
      continue
    }
    const block = blockAt(note.content, card.line)
    const delim = findDelimiter(block)
    const simple = card.variant === "f" && (card.kind === "basic" || card.kind === "concept") && delim && delim.delim.length === 2 && ns.model === MODEL && block.slice(delim.index + 2).trim() !== ""
    if (!simple || !delim) {
      report.skipped.push(`${key}: only single-line forward cards can be edited from Anki`)
      Object.assign(ns, { front, back })
      continue
    }
    const text = `${fromAnkiHtml(front).replace(/\n/g, " ")} ${delim.delim} ${fromAnkiHtml(back).replace(/\n/g, " ")}`
    const source = replaceBlockText(note.content, findBlockById(note.content, card.blockId!)!, text)
    const edited = await vault.write(card.path, source, note.hash).catch((e) => {
      if (e instanceof ConflictError) waiting.add(key)
      else skip(e)
    })
    if (!edited) continue
    const fresh = vault.cardByKey(key)
    if (fresh) Object.assign(ns, { front, back, hash: render(fresh).hash })
    report.pulledEdits++
  }

  const cards = vault.cards().filter((c) => c.blockId)
  const need = new Set<string>([root, ...cards.map(deckFor)])
  for (const d of need) if (!decks.includes(d)) await anki.call("createDeck", { deck: d })

  // `anki.json` can be gone. A note from Anki is then found by its id in the vault and a card from Fermate by its key.
  const inboxId = (noteId: number) => {
    const hash = sha1(String(noteId))
    let n = 6
    while ((state.notes[`g-${hash.slice(0, n)}:f`]?.noteId ?? noteId) !== noteId) n += 2
    return `g-${hash.slice(0, n)}`
  }
  const known = new Set(Object.values(state.notes).map((n) => n.noteId))
  const unknown = (await anki.call<number[]>("findNotes", { query: `"deck:${root}"` })).filter((id) => !known.has(id))
  const strangers = unknown.length ? (await anki.call<NoteInfo[]>("notesInfo", { notes: unknown })).filter((n) => n.noteId) : []
  const pushed = new Map(strangers.filter(isPushed).map((n) => [n.fields.Key.value, n]))
  const foreign = strangers.filter((n) => fields(n)[0] && !isPushed(n))
  if (foreign.length) {
    const cardDecks = new Map<number, string>()
    for (const c of await anki.call<{ cardId: number; deckName: string }[]>("cardsInfo", { cards: foreign.map((n) => n.cards[0]) })) cardDecks.set(c.cardId, c.deckName)
    const lines: string[] = []
    const added = new Set<string>()
    for (const info of foreign) {
      const [f, b] = fields(info)
      const id = inboxId(info.noteId)
      const key = `${id}:f`
      state.notes[key] = { noteId: info.noteId, hash: "", front: f, back: b ?? "", deck: cardDecks.get(info.cards[0]) ?? root, model: info.modelName, pulled: true }
      infos.set(info.noteId, info)
      if (vault.locateBlock(id)) continue
      const front = fromAnkiHtml(f).replace(/\n/g, " ")
      const back = fromAnkiHtml(b ?? "").replace(/\n/g, " ")
      const plain = (t: string) => (findDelimiter(t) || hasCloze(t) ? `\`${t.replace(/`/g, "'")}\`` : t)
      const clean = back && !findDelimiter(front) && !hasCloze(front)
      lines.push(clean ? `- ${front} >> ${back} ^${id}` : `- ${plain(front)} ^${id}${back ? `\n  - ${plain(back)}` : ""}`)
      added.add(key)
    }
    if (lines.length) {
      const exists = vault.files().some((x) => x.path === inbox)
      await vault.append(inbox, `${exists ? "" : "# Anki Inbox\n\nCards created in Anki. Move them into your notes whenever you like.\n\n"}${lines.join("\n")}`)
    }
    for (const info of foreign) {
      const key = `${inboxId(info.noteId)}:f`
      const card = vault.cardByKey(key)
      const ns = state.notes[key]
      if (info.modelName === MODEL) await anki.call("updateNoteFields", { note: { id: info.noteId, fields: { Key: key } } })
      if (card) ns.hash = sha1(`${toAnkiHtml(card.front)}\x1f${toAnkiHtml(card.back)}\x1f${ns.deck}`)
      if (!added.has(key)) continue
      if (!card) report.skipped.push(`${key}: the Anki note does not form a card in Markdown, check ${inbox}`)
      report.pulledNotes++
    }
  }

  const toAdd: { card: CardRow; r: ReturnType<typeof render> }[] = []
  for (const card of cards) {
    if (waiting.has(card.key)) continue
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
    let lost = pushed.get(card.key)
    if (!lost) {
      // It can also be in another deck.
      const found = await anki.call<number[]>("findNotes", { query: `"note:${MODEL}" "Key:${card.key}"` })
      if (found.length) lost = (await anki.call<NoteInfo[]>("notesInfo", { notes: found.slice(0, 1) }))[0]
    }
    if (lost) {
      const { noteId } = lost
      infos.set(noteId, lost)
      const [front, back] = fields(lost)
      if (front !== r.front || back !== r.back) {
        // Nobody knows anymore which side changed.
        conflict(card.key, [front, back])
        await anki.call("updateNoteFields", { note: { id: noteId, fields: { Front: r.front, Back: r.back } } })
        report.updated++
      }
      state.notes[card.key] = { noteId, hash: r.hash, front: r.front, back: r.back, deck: r.deck, model: MODEL, pulled: card.key === `${inboxId(noteId)}:f` || undefined }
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
        tags: ["fermate"],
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
  report.pulledReviews = await vault.importReviews(reviews)

  // A deleted note loses its schedule in Anki, so the card has to be gone for certain, and its reviews are in the log by now.
  await vault.sync()
  const cardPaths = () => new Map(vault.cards().map((c) => [c.key, c.path]))
  let current = cardPaths()
  const versions = new Map(vault.files().map((f) => [f.path, `${f.mtime} ${f.hash}`]))
  if (Object.keys(state.notes).some((key) => !current.has(key))) {
    // Another program can be writing their note in parts, and the clock of its disk can differ, so only a second look shows whether it changes.
    await new Promise((r) => setTimeout(r, REST))
    await vault.sync()
    current = cardPaths()
  }
  const files = new Map(vault.files().map((f) => [f.path, f]))
  // One that is empty can be about to be written, so its cards count as those of a missing note.
  const hasText = (path: string) => !!files.get(path)?.size
  const isWhole = (path: string) => hasText(path) && `${files.get(path)!.mtime} ${files.get(path)!.hash}` === versions.get(path)
  const renamed = new Map<string, string>()
  for (const [key, path] of current) {
    const before = state.notes[key]?.path
    if (before && basename(before) === basename(path) && !existsSync(join(vault.root, dirname(before)))) renamed.set(dirname(before), dirname(path))
  }
  for (const n of Object.values(state.notes)) {
    const folder = n.path && renamed.get(dirname(n.path))
    if (folder) n.path = posix.join(folder, basename(n.path!))
  }
  /** Folders that still have a card from the last sync. Any other one may not be mounted, even if it has a new note. */
  const folders = new Set<string>()
  for (const [key, path] of current) {
    const before = state.notes[key]?.path
    if (before && dirname(before) === dirname(path)) folders.add(dirname(path))
  }
  const leftOut = vault.leftOut()
  const isNew = (place: string) => !state.leftOut?.includes(place)
  const now = vault.now().getTime()
  const gone: [string, NoteState][] = []
  const delayed: [string, NoteState][] = []
  const unsure: [string, NoteState][] = []
  for (const [key, n] of Object.entries(state.notes)) {
    if (current.has(key) || n.model !== MODEL || n.pulled) continue
    const { path } = n
    const unread = leftOut.filter((place) => isNew(place) || n.unread?.includes(place))
    const isDelayed = path && !unread.length && (folders.has(dirname(path)) || files.has(path))
    n.unread = unread.length ? unread : undefined
    n.missing = isDelayed ? ((!hasText(path) && n.missing) || now) : undefined
    const isDeleted = path && ((!unread.length && isWhole(path)) || isTrashed(vault, key, path))
    if (!infos.has(n.noteId) || isDeleted || (n.missing !== undefined && now - n.missing >= DAY)) gone.push([key, n])
    else (isDelayed ? delayed : unsure).push([key, n])
  }
  state.leftOut = leftOut.length ? leftOut : undefined
  const list = (names: string[]) => {
    const all = [...new Set(names)]
    return all.slice(0, 10).join(", ") + (all.length > 10 ? ` and ${all.length - 10} more` : "")
  }
  const notesOf = (kept: [string, NoteState][]) => list(kept.map(([key, { path }]) => path ?? key))
  if (delayed.length) report.skipped.push(`${delayed.length} notes stay in Anki for a day, as the notes with their cards are missing: ${notesOf(delayed)}. The first sync after that deletes them if the cards are still missing.`)
  if (unsure.length) {
    const places = list(unsure.flatMap(([, { unread }]) => unread ?? []))
    report.skipped.push(`${unsure.length} notes stay in Anki, as their cards may only be out of reach: ${notesOf(unsure)}${places && `. This could not be read: ${places}`}. If they are gone for good, delete them in Anki.`)
  }
  if (gone.length) {
    await anki.call("deleteNotes", { notes: gone.map(([, n]) => n.noteId) })
    for (const [key] of gone) delete state.notes[key]
    report.deleted = gone.length
  }
  // A note that is new in a folder that is not mounted does not show that the others are gone.
  const incomplete = new Set(unsure.flatMap(([, { path }]) => (path && !folders.has(dirname(path)) ? [dirname(path)] : [])))
  for (const [key, path] of current) {
    const n = state.notes[key]
    if (!n) continue
    if (!incomplete.has(dirname(path))) n.path = path
    n.missing = n.unread = undefined
  }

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

/** `Vault.trash` adds a number to what is in the trash already. */
const withoutNumber = (name: string) => name.replace(/ \d+(?=(\.[^.]+)?$)/, "")

function trashed(folder: string, [name, ...rest]: string[]): string[] {
  const found = (ifShared(() => readdirSync(folder)) ?? []).filter((other) => withoutNumber(other) === withoutNumber(name))
  return found.flatMap((other) => (rest.length ? trashed(join(folder, other), rest) : [join(folder, other)]))
}

const isTrashed = (vault: Vault, key: string, path: string) =>
  trashed(join(vault.root, ".trash"), path.split("/")).some((note) => ifShared(() => readFileSync(note, "utf8"))?.includes(`^${key.split(":")[0]}`))

/** Undefined if another program has changed the note since it was read into the index. */
function readNote(vault: Vault, path: string): { content: string; hash: string } | undefined {
  try {
    const note = vault.read(path)
    return vault.files().some((f) => f.path === path && f.hash === note.hash) ? note : undefined
  } catch (e) {
    if (!(e instanceof NotFoundError)) throw e
  }
}

function blockAt(source: string, at: number): string {
  const line = source.split(/\r?\n/)[at] ?? ""
  return line.replace(/^\s*([-*+]|\d+[.)])\s+/, "").replace(/\s\^[\w-]+\s*$/, "")
}
