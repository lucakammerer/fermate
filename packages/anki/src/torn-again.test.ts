import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { Vault } from "@fermate/core/node"
import { afterEach, expect, it, vi } from "vitest"
import { AnkiConnect, syncAnki } from "./connect"
import { MockAnki } from "./mock"

const cleanup: (() => unknown)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const f of cleanup.splice(0).reverse()) await f()
})
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const note = (what: string, value: unknown) => console.log(`PROBE ${what}: ${JSON.stringify(value)}`)

async function synced(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "fermate-anki-again-"))
  const mock = new MockAnki()
  const url = await mock.listen()
  cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }), () => mock.close())
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  await sleep(1500)
  const open = async (days = 0) => {
    const vault = await Vault.open(dir, { now: () => new Date(Date.now() + days * 86_400_000) })
    cleanup.push(() => vault.close())
    return vault
  }
  const sync = async (vault?: Vault) => syncAnki(vault ?? (await open()), { client: new AnkiConnect(url) })
  // On a share of root the second sync begins with another `anki.json` than the first.
  await sync()
  await sync()
  note("files", readdirSync(join(dir, ".fermate")).filter((f) => /anki|index/.test(f)))
  return { dir, mock, open, sync }
}
const CARDS = ["- a >> b ^g-aaaaaa\n", "- c >> d ^g-bbbbbb\n", "- e >> f ^g-cccccc\n"]

function saveInParts(file: string, parts: string[], pause: number): Promise<void> {
  const fd = openSync(file, "w")
  writeSync(fd, parts[0])
  return (async () => {
    for (const part of parts.slice(1)) {
      await sleep(pause)
      writeSync(fd, part)
    }
    closeSync(fd)
  })()
}

/** With `SHARE` the editor is another computer, or a program on the server itself. */
const places = process.env.SHARE ? process.env.SHARE.split(",") : [""]
const cases = places.flatMap((place) => [-1000, -300, 0, 300, 1000].flatMap((ahead) => [2, 3].map((parts) => [place, ahead, parts] as const)))
it.each(cases)("a sync deletes nothing during a save %s, disk %i ms ahead, %i parts", async (place, ahead, parts) => {
  let [deleted, left] = [0, 0]
  for (const before of [0, 60]) {
    const { dir, mock, open, sync } = await synced({ "a.md": CARDS.join(""), "b.md": "- x >> y ^g-xxxxxx\n" })
    const vault = await open()
    const now = Date.now
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() - ahead)
    const file = place ? join(place, basename(dir), "a.md") : join(dir, "a.md")
    const saved = saveInParts(file, parts === 2 ? [CARDS[0], CARDS[1] + CARDS[2]] : CARDS, 150)
    await sleep(before)
    deleted += (await sync(vault)).deleted
    await saved
    clock.mockRestore()
    left += mock.notes.size
  }
  note(`save ${place || "here"}, disk ${ahead} ms ahead, ${parts} parts`, { deleted, left })
  expect(deleted).toBe(0)
})

it.each([0, 100, 300, 1000, -300])("two syncs in the middle of a save, two days apart, delete nothing, disk %i ms ahead", async (ahead) => {
  const { dir, mock, open, sync } = await synced({ "a.md": CARDS.join(""), "b.md": "- x >> y ^g-xxxxxx\n" })
  const deleted: number[] = []
  for (const days of [0, 2]) {
    const vault = await open(days)
    const now = Date.now
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() - ahead)
    const saved = saveInParts(join(dir, "a.md"), [CARDS[0], CARDS[1], CARDS[2]], 180)
    deleted.push((await sync(vault)).deleted)
    await saved
    clock.mockRestore()
    await sleep(400)
  }
  note(`two syncs during saves, disk ${ahead} ms ahead`, { deleted, left: mock.notes.size })
  expect(deleted).toEqual([0, 0])
})

it.each([true, false])("a folder that is not mounted keeps its cards, also those of a note that was empty, with its empty place there: %s", async (isPlaceThere) => {
  const { dir, mock, open, sync } = await synced({ "Bio/a.md": CARDS[0], "Med/b.md": CARDS[1], "Med/c.md": CARDS[2] })
  writeFileSync(join(dir, "Bio/a.md"), "")
  const days: [number, number][] = [[0, (await sync(await open())).deleted]]
  const away = mkdtempSync(join(tmpdir(), "fermate-away-"))
  cleanup.push(() => rmSync(away, { recursive: true, force: true }))
  for (const folder of ["Bio", "Med"]) {
    renameSync(join(dir, folder), join(away, folder))
    if (isPlaceThere) mkdirSync(join(dir, folder))
  }
  writeFileSync(join(dir, "other.md"), "- new >> note ^g-dddddd\n")
  for (const day of [0.5, 2, 40]) days.push([day, (await sync(await open(day))).deleted])
  for (const folder of ["Bio", "Med"]) {
    rmSync(join(dir, folder), { recursive: true, force: true })
    renameSync(join(away, folder), join(dir, folder))
  }
  for (const day of [41, 41.5, 43]) days.push([day, (await sync(await open(day))).deleted])
  note(`folder away, place ${isPlaceThere}`, { days, left: mock.notes.size })
  expect(days.map(([, n]) => n)).toEqual([0, 0, 0, 0, 0, 0, 1])
})

const alone = [0, 100, 300, 1000, -300].flatMap((ahead) => [2, 3, 5, 8].map((parts) => [ahead, parts] as const))
it.each(alone)("one sync deletes nothing during a save of this computer, disk %i ms ahead, %i parts", async (ahead, parts) => {
  const cards = Array.from({ length: parts }, (_, i) => `- q${i} >> a${i} ^g-aaaaa${i}\n`)
  const deleted: number[] = []
  for (const before of [0, 60, 120, 300]) {
    const { dir, open, sync } = await synced({ "a.md": cards.join(""), "b.md": "- x >> y ^g-xxxxxx\n" })
    const vault = await open()
    const now = Date.now
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() - ahead)
    const saved = saveInParts(join(dir, "a.md"), cards, 130)
    await sleep(before)
    deleted.push((await sync(vault)).deleted)
    await saved
    clock.mockRestore()
  }
  note(`save of this computer, disk ${ahead} ms ahead, ${parts} parts`, deleted)
  expect(deleted).toEqual([0, 0, 0, 0])
}, 60_000)
