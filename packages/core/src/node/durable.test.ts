import fs, { existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Vault } from "./vault"

const CARD = "- Nucleus >> DNA ^g-aaaaaa\n"
const KEY = "g-aaaaaa:f"
const cleanup: (() => unknown)[] = []
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f()
})

async function vaultWith(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "fermate-durable-"))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
  const v = await Vault.open(dir)
  cleanup.push(() => v.close())
  return { dir, v }
}

function onFlush(flush: (fd: number) => void) {
  const spy = vi.spyOn(fs, "fsyncSync").mockImplementation(flush)
  syncBuiltinESMExports()
  cleanup.push(() => (spy.mockRestore(), syncBuiltinESMExports()))
}

const diskError = () => Object.assign(new Error("EIO: i/o error, fsync"), { code: "EIO" })

describe("after the disk reported an error", () => {
  const sent: [string, (v: Vault) => unknown, string][] = [
    ["a review", (v) => v.grade(KEY, 3, { id: "r1", reps: 1 }), '"id":"r1"'],
    ["an undo", (v) => v.undo("first"), '"undo":"first"'],
    ["an import", (v) => v.importReviews([{ id: "anki-1", key: KEY, rating: 3, ts: "2026-10-05T08:00:00Z" }]), '"id":"anki-1"'],
  ]
  it.each(sent)("%s that is sent again is on the disk before it is reported as saved", async (_, send, line) => {
    const { dir, v } = await vaultWith({ "a.md": CARD })
    await v.grade(KEY, 3, { id: "first" })
    const log = join(dir, ".fermate/reviews.jsonl")
    let fails = true
    let onDisk = ""
    onFlush((fd) => {
      if (fstatSync(fd).isDirectory()) return
      if (fails) throw diskError()
      onDisk = readFileSync(log, "utf8")
    })
    await expect((async () => send(v))()).rejects.toThrow("EIO")
    fails = false
    await send(v)
    expect(onDisk).toContain(line)
  })

  it("a review without an id that is made again counts once", async () => {
    const { v } = await vaultWith({ "a.md": CARD })
    let fails = true
    onFlush((fd) => {
      if (fails && !fstatSync(fd).isDirectory()) throw diskError()
    })
    await expect(v.grade(KEY, 3, { src: "mcp" })).rejects.toThrow("EIO")
    fails = false
    expect((await v.grade(KEY, 3, { src: "mcp" })).reps).toBe(1)
  })

  it.each<[string, (v: Vault) => Promise<unknown>]>([
    ["trash", (v) => v.trash("a.md")],
    ["rename", (v) => v.rename("a.md", "New/b.md")],
  ])("%s keeps the original while the name of the copy is not on the disk", async (_, move) => {
    const { dir, v } = await vaultWith({ "a.md": CARD })
    onFlush((fd) => {
      if (fstatSync(fd).isDirectory()) throw diskError()
    })
    await move(v).catch(() => {})
    expect(existsSync(join(dir, "a.md"))).toBe(true)
  })
})

it("a note that is a link is still one after a rename", async () => {
  const { dir, v } = await vaultWith({ "Bio/Inbox.md": CARD })
  symlinkSync(join(dir, "Bio/Inbox.md"), join(dir, "Inbox.md"))
  await v.rename("Inbox.md", "Start.md")
  await v.append("Start.md", "- more")
  expect(readFileSync(join(dir, "Bio/Inbox.md"), "utf8")).toBe(`${CARD}- more\n`)
  expect(lstatSync(join(dir, "Start.md")).isSymbolicLink()).toBe(true)
})

it.skipIf(process.platform === "win32")("a note stays in its folder with a backslash in the name when it is renamed", async () => {
  const { dir, v } = await vaultWith({ "Bio\\Sub/a.md": CARD })
  await v.rename("Bio\\Sub/a.md", "Bio\\Sub/b.md")
  expect(readdirSync(join(dir, "Bio\\Sub"))).toEqual(["b.md"])
})

it("time of the flushes", async () => {
  const cards = Array.from({ length: 500 }, (_, i) => `- q${i} >> a ^g-${String(i).padStart(6, "0")}\n`)
  const time = async (run: (v: Vault) => Promise<unknown>) => {
    const notes = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`N/${i}.md`, `- question ${i} >> a\n`]))
    const { v } = await vaultWith({ "a.md": cards.join(""), ...notes })
    const start = performance.now()
    await run(v)
    return Math.round(performance.now() - start)
  }
  const reviews = async (v: Vault) => {
    for (let i = 0; i < 500; i++) await v.grade(`g-${String(i).padStart(6, "0")}:f`, 3)
  }
  const ids = async (v: Vault) => {
    for (const c of v.cards()) if (!c.blockId) await v.ensureIds(c.path, [c.tempId])
  }
  const real = [await time(reviews), await time(ids)]
  onFlush(() => {})
  const without = [await time(reviews), await time(ids)]
  console.log(`TIME 500 reviews: ${real[0]} ms, without fsync ${without[0]} ms. Ids in 1000 notes: ${real[1]} ms, without fsync ${without[1]} ms`)
}, 120_000)
