import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, utimesSync, writeFileSync, writeSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Vault } from "@fermate/core/node"
import { afterEach, expect, it, vi } from "vitest"
import { AnkiConnect, syncAnki } from "./connect"
import { MockAnki } from "./mock"

const cleanup: (() => unknown)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const f of cleanup.splice(0).reverse()) await f()
})
const note = (what: string, value: unknown) => console.log(`PROBE ${what}: ${JSON.stringify(value)}`)

async function synced(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "fermate-anki-check-"))
  const mock = new MockAnki()
  const url = await mock.listen()
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }), () => mock.close())
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
    const time = Date.now() / 1000 - 60
    utimesSync(join(dir, path), time, time)
  }
  const open = async (days = 0) => {
    const vault = await Vault.open(dir, { now: () => new Date(Date.now() + days * 86_400_000) })
    cleanup.push(() => vault.close())
    return vault
  }
  const sync = async (vault?: Vault) => syncAnki(vault ?? (await open()), { client: new AnkiConnect(url) })
  await sync()
  return { dir, mock, open, sync }
}

const CARD = "- a >> b ^g-aaaaaa\n"
const OTHER = "- c >> d ^g-bbbbbb\n"

it.each<[string, Record<string, string>, string]>([
  ["next to another note", { "a.md": CARD, "b.md": OTHER }, "a.md"],
  ["that is the only one of its folder", { "Bio/a.md": CARD, "b.md": OTHER }, "Bio/a.md"],
  ["that is the only one of the vault", { "a.md": CARD }, "a.md"],
])("the cards of a note that was emptied on purpose leave Anki after a day, %s", async (what, files, emptied) => {
  const { dir, mock, open, sync } = await synced(files)
  writeFileSync(join(dir, emptied), "")
  const time = Date.now() / 1000 - 30
  utimesSync(join(dir, emptied), time, time)
  const deleted: number[] = []
  let skipped: string[] = []
  for (const days of [0, 2, 4, 30]) {
    const report = await sync(await open(days))
    deleted.push(report.deleted)
    skipped = report.skipped
  }
  note(`emptied ${what}`, { deleted, skipped, left: mock.notes.size })
  expect(deleted.reduce((a, b) => a + b)).toBe(1)
})

it.each([0, 100, 300, 1000, -100, -300, -1000])("a sync deletes nothing while a program writes the note in parts, disk %i ms ahead", async (ahead) => {
  const { dir, mock, open, sync } = await synced({ "a.md": `- x >> y ^g-cccccc\n${CARD}`, "b.md": OTHER })
  const vault = await open()
  const now = Date.now
  if (ahead) vi.spyOn(Date, "now").mockImplementation(() => now() - ahead)
  const file = openSync(join(dir, "a.md"), "w")
  writeSync(file, "- x >> y ^g-cccccc\n")
  const written = new Promise<void>((r) => setTimeout(() => (writeSync(file, CARD), closeSync(file), r()), 120))
  const report = await sync(vault)
  await written
  note(`sync during a save, disk ${ahead} ms ahead`, { deleted: report.deleted, skipped: report.skipped, left: mock.notes.size })
  expect(report.deleted).toBe(0)
})

it.each([0, 100])("edits and new notes of Anki arrive, disk %i ms ahead", async (ahead) => {
  const { dir, mock, open, sync } = await synced({ "a.md": CARD, "b.md": OTHER })
  const vault = await open()
  const now = Date.now
  if (ahead) vi.spyOn(Date, "now").mockImplementation(() => now() - ahead)
  const [[, edited]] = [...mock.notes].filter(([, n]) => n.fields.Key === "g-aaaaaa:f")
  edited.fields.Back = "edited"
  mock.addNote("Basic", "Fermate", { Front: "new", Back: "card" })
  const skipped = [(await sync(vault)).skipped, (await sync(vault)).skipped]
  const again = await sync(await open())
  const text = ["a.md", "Anki Inbox.md"].map((path) => readFileSync(join(dir, path), "utf8"))
  note(`pull from Anki, disk ${ahead} ms ahead`, { skipped, again, text, back: edited.fields.Back, left: mock.notes.size })
  expect(text[0]).toContain("edited")
  expect(text[1]).toContain("new >> card")
  expect(edited.fields.Back).toBe("edited")
  expect(skipped).toEqual([[], []])
})
