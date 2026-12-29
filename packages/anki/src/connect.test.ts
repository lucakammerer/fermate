import { chmodSync, closeSync, cpSync, futimesSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { Vault } from "@fermate/core/node"
import { afterEach, expect, it, vi } from "vitest"
import { AnkiConnect, syncAnki } from "./connect"
import { MockAnki } from "./mock"

const cleanup: (() => unknown)[] = []
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f()
})

function files(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (!e.name.startsWith("index.db")) out[relative(dir, p)] = readFileSync(p, "utf8")
    }
  }
  walk(dir)
  return out
}

it("syncs both ways and a repeated sync changes nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-anki-"))
  cpSync(join(import.meta.dirname, "../../../demo-vault"), dir, { recursive: true, filter: (s) => !s.includes(".fermate") })
  const vault = await Vault.open(dir)
  const mock = new MockAnki()
  const url = await mock.listen()
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }), () => vault.close(), () => mock.close())
  mock.addNote("Basic", "Fermate", { Front: "Made in <b>Anki</b>", Back: "on the phone" })
  mock.models.add("Fermate")
  const odd = mock.addNote("Fermate", "Fermate", { Front: "x << 1", Back: "", Key: "" })

  const first = await syncAnki(vault, { client: new AnkiConnect(url) })
  expect(first.added).toBe(vault.cards().length - 1)
  expect(first.pulledNotes).toBe(2)
  expect(readFileSync(join(dir, "Anki Inbox.md"), "utf8")).toContain("- Made in **Anki** >> on the phone ^g-")
  expect(vault.cards().every((c) => c.blockId)).toBe(true)

  // It has the text of every card, also of those in private notes.
  expect(statSync(join(dir, ".fermate/anki.json")).mode & 0o077).toBe(0)

  const quiet = new AnkiConnect(url)
  const snapshot = files(dir)
  const second = await syncAnki(vault, { client: quiet })
  expect(quiet.mutations).toEqual([])
  expect(second).toMatchObject({ added: 0, updated: 0, deleted: 0, pulledEdits: 0, pulledNotes: 0, pulledReviews: 0, dueUpdates: 0 })
  expect(files(dir)).toEqual(snapshot)
  expect(mock.notes.has(odd)).toBe(true)

  const card = vault.cards().find((c) => c.front === "Dimension of $V$")!
  const [noteId] = [...mock.notes].find(([, n]) => n.fields.Key === card.key)!
  mock.notes.get(noteId)!.fields.Back = "Length of any basis of \\(V\\)"
  const cid = mock.notes.get(noteId)!.cards[0]
  mock.revlog.push([Date.now() - 60_000, cid, -1, 3, 4, 1, 2500, 5200, 1])

  const third = await syncAnki(vault, { client: new AnkiConnect(url) })
  expect(third).toMatchObject({ pulledEdits: 1, pulledReviews: 1, dueUpdates: 1 })
  expect(readFileSync(join(dir, card.path), "utf8")).toContain(`- Dimension of $V$ >> Length of any basis of $V$ ^${card.blockId}\n`)
  expect(vault.state(card.key)?.history.at(-1)?.rating).toBe(3)
  expect(mock.cards.get(cid)!.due).toMatch(/^\d+$/)

  const last = new AnkiConnect(url)
  const again = files(dir)
  await syncAnki(vault, { client: last })
  expect(last.mutations).toEqual([])
  expect(files(dir)).toEqual(again)
})

it("leaves notes that are not valid UTF-8 alone and syncs the rest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-anki-"))
  const latin1 = Buffer.from("- Länge >> Meter\n- Größe >> Maß ^g-latin1\n", "latin1")
  writeFileSync(join(dir, "Alt.md"), latin1)
  writeFileSync(join(dir, "Neu.md"), "- Fläche >> Quadratmeter\n")
  const vault = await Vault.open(dir)
  const mock = new MockAnki()
  const url = await mock.listen()
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }), () => vault.close(), () => mock.close())

  const error = expect.stringContaining("Alt.md is not valid UTF-8")
  expect(await syncAnki(vault, { client: new AnkiConnect(url) })).toMatchObject({ added: 2, skipped: [error] })
  const note = [...mock.notes.values()].find((n) => n.fields.Key === "g-latin1:f")!
  note.fields.Back = "changed in Anki"
  for (let i = 0; i < 2; i++) expect(await syncAnki(vault, { client: new AnkiConnect(url) })).toMatchObject({ pulledEdits: 0, conflicts: [], skipped: [error, error] })
  expect(note.fields.Back).toBe("changed in Anki")
  expect(readFileSync(join(dir, "Alt.md"))).toEqual(latin1)
})

it("loses and doubles nothing when anki.json is gone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-anki-"))
  writeFileSync(join(dir, "Geo.md"), "- Capital of Italy >> Rom ^g-italy1\n- Capital of France >> Paris ^g-france\n")
  const vault = await Vault.open(dir)
  const mock = new MockAnki()
  const url = await mock.listen()
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }), () => vault.close(), () => mock.close())
  mock.addNote("Basic", "Fermate", { Front: "Made in Anki", Back: "on the phone" })
  const own = mock.addNote("Fermate", "Fermate", { Front: "Made as Fermate", Back: "on the desktop", Key: "" })
  const sync = () => syncAnki(vault, { client: new AnkiConnect(url) })
  await sync()
  const inbox = readFileSync(join(dir, "Anki Inbox.md"), "utf8")

  rmSync(join(dir, ".fermate/anki.json"))
  const italy = [...mock.notes.values()].find((n) => n.fields.Key === "g-italy1:f")!
  italy.fields.Back = "<b>Rome</b>"
  // Nobody knows which side is newer, so the text that is replaced has to be in the report.
  expect(await sync()).toMatchObject({ added: 0, updated: 1, deleted: 0, pulledNotes: 0, skipped: [], conflicts: [{ key: "g-italy1:f", front: "Capital of Italy", back: "**Rome**" }] })
  expect(italy.fields.Back).toBe("Rom")
  expect(readFileSync(join(dir, "Anki Inbox.md"), "utf8")).toBe(inbox)
  expect(mock.notes.size).toBe(4)

  const quiet = new AnkiConnect(url)
  await syncAnki(vault, { client: quiet })
  expect(quiet.mutations).toEqual([])
  // Notes that were made in Anki stay there when their card is deleted.
  await vault.trash("Anki Inbox.md")
  expect((await sync()).deleted).toBe(0)
  expect(mock.notes.has(own)).toBe(true)
})

it.skipIf(process.getuid?.() === 0 || process.platform === "win32")("deletes nothing in Anki while the cards may be in a note that was not read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-anki-"))
  for (const [folder, text] of [["Bio", "- a >> b\n- c >> d\n"], ["Chem", "- e >> f\n"]]) {
    mkdirSync(join(dir, folder))
    writeFileSync(join(dir, folder, "a.md"), text)
  }
  const mock = new MockAnki()
  const url = await mock.listen()
  // The vault belongs to another user, who has synced too and can take the right to read the notes.
  await (await Vault.open(dir)).close()
  writeFileSync(join(dir, ".fermate/anki.json"), "")
  mkdirSync(join(dir, "lost+found"), 0)
  const user = vi.spyOn(process, "geteuid").mockReturnValue(process.geteuid!() + 1)
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }), () => mock.close(), () => user.mockRestore())
  cleanup.push(() => chmodSync(join(dir, "lost+found"), 0o700))
  const sync = async (opened?: Vault) => {
    const vault = opened ?? (await Vault.open(dir))
    return syncAnki(vault, { client: new AnkiConnect(url) }).finally(() => vault.close())
  }
  expect(await sync()).toMatchObject({ added: 3 })
  const openedBefore = await Vault.open(dir)
  chmodSync(join(dir, "Bio"), 0)
  try {
    expect(await sync()).toMatchObject({ added: 0, deleted: 0, skipped: [expect.stringContaining("Bio")] })
  } finally {
    chmodSync(join(dir, "Bio"), 0o700)
  }
  // All programs of a user share the index, which does not have the folder yet.
  await openedBefore.write("b.md", "")
  expect(await sync(openedBefore)).toMatchObject({ added: 0, deleted: 0, skipped: [] })
  expect(await sync()).toMatchObject({ added: 0, updated: 0, deleted: 0, skipped: [] })
  // What was closed all along has none of the cards.
  writeFileSync(join(dir, "Bio/a.md"), "gone\n")
  expect(await sync()).toMatchObject({ added: 0, deleted: 2, skipped: [] })
  expect(mock.notes.size).toBe(1)
  // If a folder stays closed for good, its notes can be deleted by hand.
  chmodSync(join(dir, "Chem"), 0)
  cleanup.push(() => chmodSync(join(dir, "Chem"), 0o700))
  expect(await sync()).toMatchObject({ deleted: 0, skipped: [expect.stringContaining("Chem")] })
  mock.notes.clear()
  expect(await sync()).toMatchObject({ added: 0, skipped: [] })
})

it("goes on with the notes from when Fermate was called Gyrus", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fermate-anki-"))
  writeFileSync(join(dir, "a.md"), "- Q >> A ^g-aaaaaa\n")
  const vault = await Vault.open(dir)
  const mock = new MockAnki()
  const url = await mock.listen()
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }), () => vault.close(), () => mock.close())
  mock.models.add("Gyrus")
  const old = mock.addNote("Gyrus", "Gyrus", { Front: "Q", Back: "A", Key: "g-aaaaaa:f", Source: "" })
  const report = await syncAnki(vault, { client: new AnkiConnect(url) })
  expect(report).toMatchObject({ added: 0, pulledNotes: 0, conflicts: [] })
  expect([...mock.notes.keys()]).toEqual([old])
  expect([...mock.decks]).not.toContain("Fermate")
})

const CARD = "- a >> b ^g-aaaaaa\n"

/** A vault whose cards are in Anki already. */
async function synced(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "fermate-anki-"))
  const mock = new MockAnki()
  const url = await mock.listen()
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }), () => mock.close())
  const write = () => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), text)
    }
  }
  const open = async (days = 0) => {
    const vault = await Vault.open(dir, { now: () => new Date(Date.now() + days * 86_400_000) })
    cleanup.push(() => vault.close())
    return vault
  }
  const sync = async (vault?: Vault) => syncAnki(vault ?? (await open()), { client: new AnkiConnect(url) })
  write()
  await sync()
  const noteOf = (key: string) => [...mock.notes].find(([, n]) => n.fields.Key === key)!
  return { dir, mock, url, write, open, sync, noteOf }
}

it.each<[string, string, (bio: string, away: string) => void]>([
  ["its folder is not mounted", "Bio/a.md", (bio, away) => (renameSync(bio, away), mkdirSync(bio))],
  ["its folder is not mounted and gets a new note", "Bio/a.md", (bio, away) => (renameSync(bio, away), mkdirSync(bio), writeFileSync(join(bio, "new.md"), "- g >> h\n"))],
  ["its folder has become a link", "Bio", (bio, away) => (renameSync(bio, away), symlinkSync(away, bio))],
  ["it has become a link", "Bio/a.md", (bio, away) => (renameSync(join(bio, "a.md"), away), symlinkSync(away, join(bio, "a.md")))],
  ["iCloud keeps it off this device", "Bio/.a.md.icloud", (bio) => renameSync(join(bio, "a.md"), join(bio, ".a.md.icloud"))],
])("keeps the cards of a note in Anki while %s", async (_, place, hide) => {
  const { dir, mock, write, open, sync } = await synced({ "Bio/a.md": CARD, "Bio/b.md": "- c >> d ^g-bbbbbb\n", "c.md": "- e >> f ^g-cccccc\n" })
  const before = [...mock.notes.keys()]
  const away = `${dir} away`
  cleanup.push(() => rmSync(away, { recursive: true, force: true }))
  hide(join(dir, "Bio"), away)
  for (const days of [0, 2, 4]) expect(await sync(await open(days))).toMatchObject({ deleted: 0, skipped: [expect.stringContaining(place)] })
  rmSync(join(dir, "Bio"), { recursive: true })
  write()
  expect(await sync()).toMatchObject({ added: 0 })
  expect([...mock.notes.keys()]).toEqual(expect.arrayContaining(before))
})

it("deletes the notes in Anki whose cards are gone for certain, once it has their reviews", async () => {
  const { dir, mock, open, sync, noteOf } = await synced({ "a.md": CARD, "b.md": "- c >> d ^g-bbbbbb\n- e >> f ^g-cccccc\n", "Bio/a.md": "- g >> h ^g-dddddd\n" })
  mock.revlog.push([Date.now() - 60_000, noteOf("g-aaaaaa:f")[1].cards[0], -1, 3, 4, 1, 2500, 5200, 1])
  rmSync(join(dir, "a.md"))
  writeFileSync(join(dir, "b.md"), "- c >> d ^g-bbbbbb\n")
  const vault = await open()
  await vault.trash("Bio/a.md")
  expect(await sync(vault)).toMatchObject({ deleted: 2, pulledReviews: 1, skipped: [expect.stringContaining("a.md")] })
  expect(await sync(await open(1))).toMatchObject({ deleted: 1, skipped: [] })
  expect([...mock.notes.values()].map((n) => n.fields.Key)).toEqual(["g-bbbbbb:f"])
  expect(vault.reviewEntries()).toHaveLength(1)
})

it("deletes the cards of a missing note only if it is still missing after a day", async () => {
  const { dir, mock, write, open, sync } = await synced({ "Bio/a.md": CARD, "Bio/b.md": "- c >> d ^g-bbbbbb\n" })
  const before = [...mock.notes.keys()]
  const kept = { deleted: 0, skipped: [expect.stringContaining("Bio/b.md")] }
  // A folder sync brings one file after the other.
  rmSync(join(dir, "Bio/b.md"))
  expect(await sync()).toMatchObject(kept)
  write()
  expect(await sync(await open(2))).toMatchObject({ added: 0, deleted: 0, skipped: [] })
  rmSync(join(dir, "Bio/b.md"))
  expect(await sync(await open(3))).toMatchObject(kept)
  // While the folder is not mounted, nobody knows what is in it.
  renameSync(join(dir, "Bio"), join(dir, ".away"))
  mkdirSync(join(dir, "Bio"))
  expect(await sync(await open(5))).toMatchObject(kept)
  rmSync(join(dir, "Bio"), { recursive: true })
  renameSync(join(dir, ".away"), join(dir, "Bio"))
  expect(await sync(await open(7))).toMatchObject(kept)
  expect([...mock.notes.keys()]).toEqual(before)
  expect(await sync(await open(8))).toMatchObject({ deleted: 1, skipped: [] })
})

it("deletes nothing in Anki while another program writes the note", async () => {
  const { dir, mock, open, sync } = await synced({ "a.md": CARD, "b.md": "- c >> d ^g-bbbbbb\n" })
  const vault = await open()
  const file = openSync(join(dir, "a.md"), "w")
  setTimeout(() => (writeSync(file, CARD), closeSync(file)), 90)
  expect(await sync(vault)).toMatchObject({ added: 0, deleted: 0, skipped: [] })
  expect(mock.notes.size).toBe(2)
})

it.each([-300, 300])("deletes nothing in Anki between two parts of a note, on a disk whose clock is %i ms ahead", async (ahead) => {
  const { dir, mock, open, sync } = await synced({ "a.md": `- c >> d ^g-bbbbbb\n${CARD}` })
  const vault = await open()
  const now = Date.now
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now() - ahead)
  cleanup.push(() => clock.mockRestore())
  const file = openSync(join(dir, "a.md"), "w")
  writeSync(file, "- c >> d ^g-bbbbbb\n")
  setTimeout(() => (writeSync(file, CARD), closeSync(file)), 120)
  expect(await sync(vault)).toMatchObject({ added: 0, deleted: 0 })
  expect(mock.notes.size).toBe(2)
})

it("deletes nothing in Anki between two parts of a note that keeps its time until it is closed", async () => {
  const { dir, mock, open, sync } = await synced({ "a.md": `- c >> d ^g-bbbbbb\n${CARD}` })
  const vault = await open()
  const file = openSync(join(dir, "a.md"), "w")
  const write = (text: string) => (writeSync(file, text), futimesSync(file, 1_700_000_000, 1_700_000_000))
  write("- c >> d ^g-bbbbbb\n")
  setTimeout(() => (write("- e"), setTimeout(() => (write(` >> f\n${CARD}`), closeSync(file)), 150)), 120)
  expect(await sync(vault)).toMatchObject({ deleted: 0 })
  expect(mock.notes.size).toBeGreaterThan(1)
})

it("counts no day for a note that is only half there each time", async () => {
  const { dir, open, sync } = await synced({ "a.md": `- c >> d ^g-bbbbbb\n${CARD}` })
  const now = Date.now
  for (const days of [0, 2]) {
    const vault = await open(days)
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() - 1000)
    const file = openSync(join(dir, "a.md"), "w")
    writeSync(file, "- c >> d ^g-bbbbbb\n")
    const parts = ["- e", " >> f\n"].map((part, i) => new Promise<void>((r) => setTimeout(() => (writeSync(file, part), r()), 130 * (i + 1))))
    expect(await sync(vault)).toMatchObject({ deleted: 0 })
    await Promise.all(parts)
    writeSync(file, CARD)
    closeSync(file)
    clock.mockRestore()
  }
})

it.each(["b.md", "Bio/b.md"])("deletes the cards of an empty note only if it is still empty after a day, next to %s", async (other) => {
  const { dir, open, sync } = await synced({ "a.md": CARD, [other]: "- c >> d ^g-bbbbbb\n" })
  writeFileSync(join(dir, "a.md"), "")
  for (const days of [0, 0.5]) expect(await sync(await open(days))).toMatchObject({ deleted: 0, skipped: [expect.stringContaining("a.md")] })
  expect(await sync(await open(2))).toMatchObject({ deleted: 1, skipped: [] })
})

it("deletes the cards of a note whose name was in the trash already", async () => {
  const { open, sync } = await synced({ "Bio/a.md": CARD, ".trash/Bio/a.md": "older\n" })
  const vault = await open()
  await vault.trash("Bio/a.md")
  expect(await sync(vault)).toMatchObject({ deleted: 1, skipped: [] })
})

it("finds the notes of a renamed folder in the new one", async () => {
  const { dir, sync } = await synced({ "Bio/a.md": `${CARD}- c >> d ^g-bbbbbb\n`, "Bio/b.md": "- e >> f ^g-cccccc\n" })
  renameSync(join(dir, "Bio"), join(dir, "Biology"))
  writeFileSync(join(dir, "Biology/a.md"), CARD)
  writeFileSync(join(dir, "Biology/b.md"), "gone\n")
  expect(await sync()).toMatchObject({ added: 0, deleted: 2, skipped: [] })
})

it("names the notes whose cards may be behind a new link, and goes on deleting others", async () => {
  const { dir, sync } = await synced({ "a.md": `${CARD}- c >> d ^g-bbbbbb\n`, "b.md": "- e >> f ^g-cccccc\n- g >> h ^g-dddddd\n" })
  symlinkSync(tmpdir(), join(dir, "linked"))
  writeFileSync(join(dir, "a.md"), CARD)
  const kept = [expect.stringMatching(/a\.md.*linked/)]
  expect(await sync()).toMatchObject({ deleted: 0, skipped: kept })
  writeFileSync(join(dir, "b.md"), "- e >> f ^g-cccccc\n")
  expect(await sync()).toMatchObject({ deleted: 1, skipped: kept })
  rmSync(join(dir, "linked"))
  expect(await sync()).toMatchObject({ deleted: 1, skipped: [] })
})

it("keeps the notes in Anki of missing cards from before anki.json had their notes", async () => {
  const { dir, open, sync } = await synced({ "a.md": CARD, "b.md": "- c >> d ^g-bbbbbb\n" })
  const file = join(dir, ".fermate/anki.json")
  writeFileSync(file, JSON.stringify(JSON.parse(readFileSync(file, "utf8")), (key, value) => (["path", "leftOut"].includes(key) ? undefined : value)))
  rmSync(join(dir, "b.md"))
  for (const days of [0, 2]) expect(await sync(await open(days))).toMatchObject({ deleted: 0, skipped: [expect.stringContaining("g-bbbbbb")] })
})

it("keeps the note in Anki of a card that another program moves after the vault was opened", async () => {
  const { dir, mock, open, sync, noteOf } = await synced({ "a.md": CARD, "b.md": "" })
  const [id] = noteOf("g-aaaaaa:f")
  writeFileSync(join(dir, "a.md"), `${CARD}- c >> d\n`)
  const vault = await open()
  writeFileSync(join(dir, "b.md"), CARD)
  writeFileSync(join(dir, "a.md"), "- c >> d\n")
  await sync(vault)
  expect(mock.notes.has(id)).toBe(true)
})

it("loses neither an edit from Anki nor what another program writes to the card during the sync", async () => {
  const { dir, url, open, sync, noteOf } = await synced({ "a.md": CARD })
  const [, note] = noteOf("g-aaaaaa:f")
  note.fields.Back = "written in Anki"
  class Interrupted extends AnkiConnect {
    override async call<T>(action: string, params?: Record<string, unknown>): Promise<T> {
      const result = await super.call<T>(action, params)
      if (action === "notesInfo") writeFileSync(join(dir, "a.md"), "- a >> written in Obsidian ^g-aaaaaa\n")
      return result
    }
  }
  expect(await syncAnki(await open(), { client: new Interrupted(url) })).toMatchObject({ pulledEdits: 0, updated: 0 })
  expect(readFileSync(join(dir, "a.md"), "utf8")).toContain("written in Obsidian")
  expect(note.fields.Back).toBe("written in Anki")
  expect((await sync()).conflicts).toMatchObject([{ back: "written in Anki" }])
})
