import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Vault } from "@fermate/core/node"
import { afterEach, expect, it } from "vitest"
import { AnkiConnect, syncAnki } from "./connect"
import { MockAnki } from "./mock"

const cleanup: (() => unknown)[] = []
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f()
})

async function anki() {
  const mock = new MockAnki()
  const url = await mock.listen()
  cleanup.push(() => mock.close())
  return { mock, url }
}

function folder(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "fermate-anki-"))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  put(dir, files)
  return dir
}

function put(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
}

async function sync(dir: string, url: string) {
  const vault = await Vault.open(dir)
  try {
    return await syncAnki(vault, { client: new AnkiConnect(url) })
  } finally {
    await vault.close()
  }
}

const A = { "Bio/a.md": "- a >> b ^g-aaaaaa\n" }
const B = { "Bio/b.md": "- c >> d ^g-bbbbbb\n" }

it("keeps cards in Anki whose new note a folder sync has not brought to this computer yet", async () => {
  const { mock, url } = await anki()
  const [first, second] = [folder({ ...A, ...B }), folder(A)]
  await sync(first, url)
  const before = [...mock.notes.keys()]
  // Folder syncs bring one file after the other, and `.fermate` comes before `Bio`.
  put(second, { ".fermate/anki.json": readFileSync(join(first, ".fermate/anki.json"), "utf8") })
  expect.soft((await sync(second, url)).deleted).toBe(0)
  put(second, B)
  await sync(second, url)
  expect([...mock.notes.keys()]).toEqual(before)
})

it("keeps cards in Anki while their folder is not mounted and a note of it is written again there", async () => {
  const { mock, url } = await anki()
  const dir = folder({ ...A, ...B, "c.md": "- e >> f ^g-cccccc\n" })
  await sync(dir, url)
  const away = `${dir} away`
  cleanup.push(() => rmSync(away, { recursive: true, force: true }))
  renameSync(join(dir, "Bio"), away)
  put(dir, A)
  expect((await sync(dir, url)).deleted).toBe(0)
  expect(mock.notes.size).toBe(3)
})

it("deletes the cards of a second note with the same name from the trash", async () => {
  const { url } = await anki()
  const dir = folder({ ...A, ".trash/Bio/a.md": "older\n" })
  await sync(dir, url)
  const vault = await Vault.open(dir)
  await vault.trash("Bio/a.md")
  await vault.close()
  expect(await sync(dir, url)).toMatchObject({ deleted: 1, skipped: [] })
})

it("does not say forever that a note could not be read whose other cards are in a renamed folder", async () => {
  const { url } = await anki()
  const dir = folder({ "Bio/a.md": "- a >> b ^g-aaaaaa\n- c >> d ^g-bbbbbb\n" })
  await sync(dir, url)
  renameSync(join(dir, "Bio"), join(dir, "Biology"))
  put(dir, { "Biology/a.md": "- a >> b ^g-aaaaaa\n" })
  await sync(dir, url)
  expect((await sync(dir, url)).skipped).toEqual([])
})

it("changes nothing in Anki the second time after a long text above a card was cut", async () => {
  const { url } = await anki()
  const dir = folder({ "a.md": `- ${"word ".repeat(60)}\n  - a ;; b ^g-aaaaaa\n` })
  await sync(dir, url)
  const vault = await Vault.open(dir)
  const client = new AnkiConnect(url)
  await syncAnki(vault, { client })
  await vault.close()
  expect(client.mutations).toEqual([])
})

it("goes on deleting after a link came into the vault in the same days as a card went, or names the notes to delete by hand", async () => {
  const { url } = await anki()
  const dir = folder({ "a.md": "- a >> b ^g-aaaaaa\n- c >> d ^g-bbbbbb\n", "b.md": "- e >> f ^g-cccccc\n- g >> h ^g-dddddd\n" })
  await sync(dir, url)
  symlinkSync(folder({ "x.md": "" }), join(dir, "linked"))
  put(dir, { "a.md": "- a >> b ^g-aaaaaa\n" })
  await sync(dir, url)
  put(dir, { "b.md": "- e >> f ^g-cccccc\n" })
  const { deleted, skipped } = await sync(dir, url)
  expect(deleted ? "a.md b.md" : skipped.join()).toMatch(/a\.md.*b\.md/)
})
