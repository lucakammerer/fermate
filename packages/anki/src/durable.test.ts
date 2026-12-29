import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Vault } from "@fermate/core/node"
import { afterEach, expect, it } from "vitest"
import { AnkiConnect, syncAnki } from "./connect"
import { MockAnki } from "./mock"

const CARD = "- a >> b ^g-aaaaaa\n"
const cleanup: (() => unknown)[] = []
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f()
})

/** A vault whose cards are in Anki already. */
async function synced(files: Record<string, string>) {
  const [dir, away] = [mkdtempSync(join(tmpdir(), "fermate-anki-")), mkdtempSync(join(tmpdir(), "fermate-away-"))]
  const mock = new MockAnki()
  const url = await mock.listen()
  cleanup.push(() => mock.close(), () => [dir, away].forEach((d) => rmSync(d, { recursive: true, force: true })))
  mkdirSync(join(dir, "Bio"))
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text)
  const open = async () => {
    const vault = await Vault.open(dir)
    cleanup.push(() => vault.close())
    return vault
  }
  const sync = async (vault?: Vault) => syncAnki(vault ?? (await open()), { client: new AnkiConnect(url) })
  await sync()
  return { dir, away: join(away, "Bio"), mock, open, sync, before: [...mock.notes.keys()] }
}

it("keeps the notes in Anki while a folder of the vault is not mounted", async () => {
  const { dir, away, mock, sync, before } = await synced({ "Bio/a.md": CARD, "Bio/b.md": "- c >> d ^g-bbbbbb\n", "c.md": "" })
  renameSync(join(dir, "Bio"), away)
  // What is left of a mount.
  mkdirSync(join(dir, "Bio"))
  await sync()
  rmSync(join(dir, "Bio"), { recursive: true })
  renameSync(away, join(dir, "Bio"))
  await sync()
  expect([...mock.notes.keys()]).toEqual(before)
})

it("keeps the notes in Anki when a folder or a note becomes a link", async () => {
  const { dir, away, mock, sync, before } = await synced({ "Bio/a.md": CARD, "c.md": "" })
  renameSync(join(dir, "Bio"), away)
  symlinkSync(away, join(dir, "Bio"))
  const report = await sync()
  expect([...mock.notes.keys()]).toEqual(before)
  expect(report.skipped).toHaveLength(1)
})

it("keeps the note in Anki of a card that another program moves after the vault was opened", async () => {
  const { dir, mock, open, sync, before } = await synced({ "a.md": CARD, "b.md": "" })
  writeFileSync(join(dir, "a.md"), `${CARD}- c >> d\n`)
  const vault = await open()
  writeFileSync(join(dir, "b.md"), CARD)
  writeFileSync(join(dir, "a.md"), "- c >> d\n")
  await sync(vault)
  expect(mock.notes.has(before[0])).toBe(true)
})

it("does not replace what another program wrote after the vault was opened by an edit from Anki", async () => {
  const { dir, mock, open, sync, before } = await synced({ "a.md": CARD })
  const vault = await open()
  writeFileSync(join(dir, "a.md"), "- a >> written in Obsidian ^g-aaaaaa\n")
  mock.notes.get(before[0])!.fields.Back = "written in Anki"
  await sync(vault)
  expect(readFileSync(join(dir, "a.md"), "utf8")).toContain("written in Obsidian")
})

it("takes the reviews from Anki before it deletes a note there", async () => {
  const { dir, mock, open, sync, before } = await synced({ "a.md": CARD })
  mock.revlog.push([Date.now() - 60_000, mock.notes.get(before[0])!.cards[0], -1, 3, 4, 1, 2500, 5200, 1])
  rmSync(join(dir, "a.md"))
  await sync()
  writeFileSync(join(dir, "a.md"), CARD)
  await sync()
  expect((await open()).reviewEntries()).toHaveLength(1)
})
