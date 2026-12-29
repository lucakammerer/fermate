import { execFileSync, spawn } from "node:child_process"
import { EventEmitter, once } from "node:events"
import fs, { chmodSync, chownSync, cpSync, existsSync, fstatSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, appendFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { extractLinks, parseBlocks } from "../markdown"
import { ConflictError, GradedError, commonAccess, isFolderLike } from "./fs"
import { dailyNote, linkMention, preview, saveAttachment, tagged, unlinked } from "./notes"
import { applyPlan, emptyPlan, resolvePlan } from "./plan"
import { Vault, setFrontmatter } from "./vault"

const DEMO = join(import.meta.dirname, "../../../../demo-vault")
const dirs: string[] = []
const vaults: Vault[] = []

function copyDemo(): string {
  const dir = mkdtempSync(join(tmpdir(), "fermate-"))
  cpSync(DEMO, dir, { recursive: true, filter: (s) => !s.includes(".fermate") })
  dirs.push(dir)
  return dir
}

function vaultWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "fermate-"))
  dirs.push(dir)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true })
    writeFileSync(join(dir, path), content)
    // As if nobody had written it just now.
    const before = Date.now() / 1000 - 60
    utimesSync(join(dir, path), before, before)
  }
  return dir
}

const CARD = "- Nucleus >> DNA ^g-aaaaaa\n"
const KEY = "g-aaaaaa:f"
const reviewLine = (id: string, day: string) => `${JSON.stringify({ id, key: KEY, rating: 3, ts: `${day}T08:00:00Z` })}\n`

function snapshot(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else out.set(relative(dir, p), readFileSync(p))
    }
  }
  walk(dir)
  return out
}

/** Runs `flush` in the place of every flush to the disk. */
async function withFlush(flush: (fd: number) => void, run: () => unknown) {
  const spy = vi.spyOn(fs, "fsyncSync").mockImplementation(flush)
  syncBuiltinESMExports()
  try {
    await run()
  } finally {
    spy.mockRestore()
    syncBuiltinESMExports()
  }
}

const diskError = (code: string) => Object.assign(new Error(code), { code })

async function open(dir: string, watch = false) {
  const v = await Vault.open(dir, { watch })
  vaults.push(v)
  return v
}

/** A program of its own that has said that it runs. `out` is what it says after that. */
async function start(script: string, dir: string) {
  const imports = `import fs from "node:fs"
    import { Vault } from ${JSON.stringify(join(import.meta.dirname, "vault.ts"))}
    process.chdir(process.argv[1])
    const running = () => console.log("running")
    `
  const program = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", imports + script, dir], { stdio: ["ignore", "pipe", "inherit"] })
  const out: string[] = []
  program.stdout.on("data", (text) => out.push(String(text)))
  const exit = once(program, "close")
  await once(program.stdout, "data")
  return {
    out: async () => {
      expect(await exit).toEqual([0, null])
      return out.join("").replace("running", "").trim()
    },
  }
}

/** Like Obsidian, which empties the file before it writes the text, and a long one in parts. */
const saveInParts = (path: string, text: string) => `const text = ${JSON.stringify(text)}
  const file = fs.openSync("${path}", "w")
  running()
  for (const part of [text.slice(0, text.length / 2), text.slice(text.length / 2)]) {
    await new Promise((r) => setTimeout(r, 90))
    fs.writeSync(file, part)
  }
  fs.closeSync(file)`

/** The files as the folders list them, which is also what a vault that is opened now has. */
async function expectAsOnDisk(v: Vault, dir: string) {
  const state = (vault: Vault) => [vault.files().map((f) => f.path), vault.cards().map((c) => [c.path, c.front])]
  const paths = [...snapshot(dir).keys()].sort()
  await vi.waitFor(() => expect(v.files().map((f) => f.path).sort()).toEqual(paths), 4000)
  expect(state(v)).toEqual(state(await open(dir)))
}

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const v of vaults.splice(0)) await v.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe("vault", () => {
  it("segments every demo file losslessly and indexing never touches files", async () => {
    const dir = copyDemo()
    const before = snapshot(dir)
    for (const [path, buf] of before) {
      if (!path.endsWith(".md")) continue
      const text = buf.toString("utf8")
      expect(parseBlocks(text).map((b) => text.slice(b.start, b.end)).join(""), path).toBe(text)
    }
    const v = await open(dir)
    expect(v.cards().length).toBeGreaterThan(70)
    v.due()
    v.stats()
    expect(snapshot(dir)).toEqual(before)
  })

  it("grading a new card only inserts its block id", async () => {
    const dir = copyDemo()
    const before = snapshot(dir)
    const v = await open(dir)
    const card = v.cards().find((c) => !c.blockId && c.path.endsWith("03 Eigenvalues.md"))!
    const graded = await v.grade(card.key, 3)
    expect(graded.blockId).toMatch(/^g-[a-z0-9]{6}$/)
    const after = snapshot(dir)
    for (const [p, buf] of before) if (p !== card.path) expect(after.get(p), p).toEqual(buf)
    const old = before.get(card.path)!.toString()
    const now = after.get(card.path)!.toString()
    expect(now.replace(` ^${graded.blockId}`, "")).toBe(old)
    expect(now).toContain(` ^${graded.blockId}\r\n`)
    expect(v.state(graded.key)?.history).toHaveLength(1)
  })

  it("counts every review of a queue for the card that was shown, also with the same text twice", async () => {
    const facts = "  - {{Shape}} and {{size}}\r\n  - Location ;; cytoplasm\r\n"
    const dir = vaultWith({ "Cell.md": `# Cell\r\n- Ribosome\r\n${facts}- Vesicle\r\n${facts}` })
    // Neither sees what the other writes, and the last one starts after the queue was loaded.
    const [server, agent] = [await open(dir), await open(dir)]
    const queue = server.due()
    expect(queue).toHaveLength(6)
    const shown = queue.map((c) => [c.line, c.variant])
    const counted = []
    for (const [i, { key }] of queue.entries()) {
      const v = i === 4 ? await open(dir) : [server, agent][i % 2]
      const card = await v.grade(key, 3)
      counted.push([card.line, card.variant])
    }
    expect(counted).toEqual(shown)
    const v = await open(dir)
    expect(v.cards().map((c) => v.state(c.key)?.history.length)).toEqual(Array(6).fill(1))
  })

  it("counts a review for the card that was shown when its text has changed since", async () => {
    const v = await open(vaultWith({ "Cell.md": "- {{Shape}} and {{size}}\n- {{Shape}} and {{size}}\n" }))
    const queue = v.due()
    for (const { key } of [queue[0], queue[2]]) await v.grade(key, 3)
    await v.edit("Cell.md", (source) => source.replace("Shape", "Form"))
    expect((await v.grade(queue[1].key, 3)).line).toBe(0)
  })

  const equal = "- Nucleus >> DNA\n"
  // The lines that the reviews of the cards from before count for. No line: the review is refused.
  it.each([
    ["was added", `${equal}\n# B\n\n${equal}`, `${equal}\n${equal}\n# B\n\n${equal}`, [undefined, undefined]],
    ["was deleted", `${equal}- RNA\n${equal}`, `- RNA\n${equal}`, [undefined, undefined]],
    ["was replaced", `# A\n${equal}# B\n${equal}`, `# B\n${equal}# C\n${equal}`, [undefined, 1]],
    ["was moved", `# A\n${equal}# B\n${equal}`, `# B\n${equal}# A\n${equal}`, [3, 1]],
    ["has other answers", "# A\n- Parts >>>\n  - a\n# B\n- Parts >>>\n  - b\n", "# B\n- Parts >>>\n  - b\n# A\n- Parts >>>\n  - a\n", [4, 1]],
    ["got a heading and a line below", `${equal}- Nucleus >> DNA`, `# Cell\n${equal}${equal}- Membrane >> lipids\n`, [1, 2]],
  ])("counts no review for another card with the same text when one %s", async (_, before, after, lines) => {
    for (const [i, line] of lines.entries()) {
      const dir = vaultWith({ "Bio.md": before })
      const v = await open(dir)
      const { key } = v.cards()[i]
      writeFileSync(join(dir, "Bio.md"), after)
      if (line !== undefined) expect((await v.grade(key, 3)).line).toBe(line)
      else {
        await expect(v.grade(key, 3)).rejects.toThrow()
        expect(readFileSync(join(dir, "Bio.md"), "utf8")).toBe(after)
        expect(v.reviewEntries()).toHaveLength(0)
      }
    }
  })

  it("forgets the key from before the first review of a card when another card has it", async () => {
    const cloze = "- {{Nucleus}} holds {{DNA}}\n"
    const v = await open(vaultWith({ "Bio.md": cloze }))
    const [first, second] = v.cards().map((c) => c.key)
    const { blockId } = await v.grade(first, 3)
    await v.updateBlock(blockId!, "{{Nucleus}} contains {{DNA}}")
    await v.append("Bio.md", cloze)
    expect(v.cards().map((c) => c.key)).toContain(second)
    await v.edit("Bio.md", (note) => note.replace(cloze, "- {{Nucleus}} stores {{DNA}}\n"))
    await expect(v.grade(second, 3)).rejects.toThrow()
  })

  it("keeps the reviews of cards with the same text from an older version", async () => {
    const log = [1, 2].map((day) => reviewLine(`r-${day}`, `2026-10-0${day}`)).join("")
    const dir = vaultWith({ "Bio.md": `${equal}${CARD}${equal}`, ".fermate/reviews.jsonl": log })
    await (await Vault.open(dir)).close()
    const index = new DatabaseSync(join(dir, ".fermate/index.db"))
    index.exec(`UPDATE cards SET key = 'h-' || rowid || ':f', data = json_set(data, '$.key', 'h-' || rowid || ':f', '$.tempId', 'h-' || rowid) WHERE key <> '${KEY}'; PRAGMA user_version = 31`)
    index.close()
    const v = await open(dir)
    expect(v.cards().map((c) => v.state(c.key)?.history.length ?? 0)).toEqual([0, 2, 0])
    for (const { key } of v.cards().filter((c) => !c.blockId)) await v.grade(key, 3)
    expect(v.cards().map((c) => v.state(c.key)?.history.length)).toEqual([1, 2, 1])
  })

  it("applies concurrent block updates to one file without losing any", async () => {
    const dir = copyDemo()
    const path = "Inbox.md"
    writeFileSync(join(dir, path), Array.from({ length: 20 }, (_, i) => `- item ${i} ^b-${i}`).join("\n") + "\n")
    const v = await open(dir)
    await Promise.all(Array.from({ length: 20 }, (_, i) => v.updateBlock(`b-${i}`, `changed ${i}`)))
    const text = readFileSync(join(dir, path), "utf8")
    for (let i = 0; i < 20; i++) expect(text).toContain(`- changed ${i} ^b-${i}\n`)
  })

  it("rejects writes based on a stale hash", async () => {
    const dir = copyDemo()
    const v = await open(dir)
    const { hash } = v.read("Inbox.md")
    await v.write("Inbox.md", "first\n", hash)
    await expect(v.write("Inbox.md", "second\n", hash)).rejects.toBeInstanceOf(ConflictError)
    expect(readFileSync(join(dir, "Inbox.md"), "utf8")).toBe("first\n")
  })

  it("makes a save only once, also after the note went back to what it was before and the vault was opened again", async () => {
    const dir = vaultWith({ "a.md": "old\n" })
    const first = await Vault.open(dir)
    const { hash } = first.read("a.md")
    await first.write("a.md", "mine\n", hash, { page: "p", n: 2 })
    await first.close()
    writeFileSync(join(dir, "a.md"), "old\n")
    const v = await open(dir)
    for (const n of [1, 2]) await expect(v.write("a.md", "mine\n", hash, { page: "p", n })).rejects.toMatchObject({ current: "old\n", hash, arrived: true })
    await expect(v.write("a.md", "mine\n", "stale", { page: "p", n: 3 })).rejects.toMatchObject({ arrived: false })
    await v.write("a.md", "mine\n", hash, { page: "p", n: 3 })
    expect(v.read("a.md").content).toBe("mine\n")
  })

  it("never writes a note that is not valid UTF-8", async () => {
    const dir = copyDemo()
    const latin1 = Buffer.from("# Größen\n\n- Länge >> Meter\n- Größe >> Maß ^g-latin1\n\nSiehe [[Ziel]] und [[Ziel|Übersicht]].\n", "latin1")
    writeFileSync(join(dir, "Alt.md"), latin1)
    writeFileSync(join(dir, "Ziel.md"), "\uFEFF- Fläche >> Quadratmeter\n")
    const v = await open(dir)
    const before = snapshot(dir)
    const card = v.cards().find((c) => c.path === "Alt.md" && !c.blockId)!
    const error = /^Alt\.md is not valid UTF-8, so it cannot be changed\. Save it as UTF-8 first\.$/
    await expect(v.grade(card.key, 3)).rejects.toThrow(error)
    await expect(v.updateBlock("g-latin1", "neu >> alt")).rejects.toThrow(error)
    await expect(v.append("Alt.md", "- neu")).rejects.toThrow(error)
    const { content, hash } = v.read("Alt.md")
    await expect(v.write("Alt.md", `${content}neu\n`, hash)).rejects.toThrow(error)
    await expect(v.write("Alt.md", "neu\n")).rejects.toThrow(error)
    await expect(v.rename("Ziel.md", "Neues Ziel.md")).rejects.toThrow(error)
    expect(snapshot(dir)).toEqual(before)
    expect(v.reviewEntries()).toHaveLength(0)

    const { blockId } = await v.grade(v.cards().find((c) => c.path === "Ziel.md")!.key, 3)
    expect(readFileSync(join(dir, "Ziel.md"), "utf8")).toBe(`\uFEFF- Fläche >> Quadratmeter ^${blockId}\n`)
  })

  it("serializes parallel grades into a valid review log", async () => {
    const dir = copyDemo()
    const v = await open(dir)
    const fresh = v.cards().filter((c) => !c.blockId).slice(0, 12)
    await Promise.all(fresh.map((c) => v.grade(c.key, 3)))
    const lines = readFileSync(join(dir, ".fermate/reviews.jsonl"), "utf8").trim().split("\n")
    expect(lines.map((l) => JSON.parse(l).key).every((k: string) => k.startsWith("g-"))).toBe(true)
    expect(new Set(lines.map((l) => JSON.parse(l).key)).size).toBe(fresh.length)
  })

  it("picks up external edits and review appends from other processes", async () => {
    const dir = copyDemo()
    const v = await open(dir, true)
    const events: string[] = []
    v.on("event", (e) => events.push(e.type === "file" ? e.path : e.type))
    writeFileSync(join(dir, "Inbox.md"), "- Fresh card >> from outside ^g-ext001\n")
    await waitFor(() => !!v.cardByKey("g-ext001:f"))
    appendFileSync(join(dir, ".fermate/reviews.jsonl"), `${JSON.stringify({ id: "rx", key: "g-ext001:f", rating: 3, ts: new Date().toISOString() })}\n`)
    await waitFor(() => !!v.state("g-ext001:f"))
    expect(events).toContain("Inbox.md")
    expect(events).toContain("reviews")
  })

  it("reports a change of another program that an edit without one of its own found", async () => {
    const dir = vaultWith({ "Bio.md": "old\n" })
    const v = await open(dir)
    const events: string[] = []
    v.on("event", (e) => events.push(e.path))
    writeFileSync(join(dir, "Bio.md"), CARD)
    await v.edit("Bio.md", (source) => source)
    expect(v.cards()).toHaveLength(1)
    expect(events).toEqual(["Bio.md"])
  })

  it("notices what a second vault changes, and its own writes only once", async () => {
    const dir = vaultWith({
      "Bio/course.md": "---\nexam: 2026-10-12\n---\n",
      "Bio/Cell.md": CARD,
      "Chemistry/course.md": "",
      "Mine.md": "mine\n",
      "Old.md": "old\n",
      "Gone.md": "gone\n",
      "Theirs.md": "- Theirs >> Card\n",
      ".fermate/reviews.jsonl": ["2026-10-01", "2026-10-02", "2026-10-06"].map((day) => reviewLine(day, day)).join(""),
    })
    const v = await open(dir, true)
    const other = await open(dir)
    const events: string[] = []
    v.on("event", (e) => events.push(e.type === "file" ? `${e.deleted ? "-" : "+"}${e.path}` : e.type))
    const expectEvents = async (...expected: string[]) => {
      await waitFor(() => expected.every((e) => events.includes(e)))
      expect(events.splice(0).sort()).toEqual(expected.sort())
      const fresh = await open(dir)
      expect(v.cards()).toEqual(fresh.cards())
      for (const c of fresh.cards()) expect(v.state(c.key), c.key).toEqual(fresh.state(c.key))
    }

    await v.append("Mine.md", "more\n")
    await v.rename("Old.md", "New.md")
    await v.trash("Gone.md")
    await v.writeBinary(() => "cell.png", new Uint8Array([1]))
    await new Promise((r) => setTimeout(r, 500))
    await expectEvents("+Mine.md", "-Old.md", "+New.md", "-Gone.md", "+cell.png")

    await other.append("Bio/Cell.md", "- Ribosome >> Protein\n")
    await expectEvents("+Bio/Cell.md")
    await other.grade(other.cards()[1].key, 4, { now: new Date("2026-10-06T08:00:00Z") })
    await expectEvents("+Bio/Cell.md", "reviews")
    await other.rename("Bio/Cell.md", "Chemistry/Cell.md")
    await other.grade(KEY, 3, { now: new Date("2026-10-08T08:00:00Z") })
    await v.append("Mine.md", "- Atom >> Nucleus\n")
    await expectEvents("+Mine.md", "-Bio/Cell.md", "+Chemistry/Cell.md", "reviews")
    await other.trash("Theirs.md")
    await other.trash("cell.png")
    await expectEvents("-Theirs.md", "-cell.png")
  })

  it("keeps files behind links out of the vault when they change", async () => {
    const outside = vaultWith({ "a.md": "" })
    const dir = vaultWith({ "Bio.md": CARD, "Moved/b.md": "- Moved >> Card\n" })
    symlinkSync(outside, join(dir, "Folder"))
    const v = await open(dir, true)
    const events: string[] = []
    v.on("event", (e) => events.push(e.path))
    symlinkSync(join(outside, "a.md"), join(dir, "Note.md"))
    writeFileSync(join(outside, "a.md"), "- Link >> Card\n")
    renameSync(join(dir, "Moved"), join(outside, "Moved"))
    symlinkSync(join(outside, "Moved"), join(dir, "Moved"))
    await new Promise((r) => setTimeout(r, 500))
    writeFileSync(join(dir, "Bio.md"), "")
    await waitFor(() => events.includes("Bio.md"))
    expect(events).toEqual(["Moved/b.md", "Bio.md"])
    expect(v.files().map((f) => f.path)).toEqual(["Bio.md"])
  })

  it("loses the cards of a folder when a file takes its name", async () => {
    const dir = vaultWith({ "Bio/Sub/a.md": CARD })
    const v = await open(dir, true)
    rmSync(join(dir, "Bio"), { recursive: true })
    writeFileSync(join(dir, "Bio"), "")
    await waitFor(() => v.cards().length === 0)
  })

  it("notices replaced folders when the system reports only a change of one", async () => {
    const dir = realpathSync(vaultWith({ "Bio/Sub/a.md": CARD, "Chem/Sub/d.md": CARD, "Physics/Sub/b.md": "- b >> card\n" }))
    const listeners = new Map<string, (event: string, name: string) => void>()
    const spy = vi.spyOn(fs, "watch").mockImplementation(((path: string, _: object, listener: () => void) => {
      listeners.set(path, listener)
      return Object.assign(new EventEmitter(), { close() {} })
    }) as unknown as typeof fs.watch)
    syncBuiltinESMExports()
    try {
      const v = await open(dir, true)
      const paths = () => v.cards().map((c) => c.path)
      const change = (name: string) => listeners.get(join(dir, name))!("change", name)
      rmSync(join(dir, "Bio"), { recursive: true })
      writeFileSync(join(dir, "Bio"), "")
      change("Bio")
      await waitFor(() => paths().join() === "Chem/Sub/d.md,Physics/Sub/b.md")
      for (const name of ["Chem", "Physics"]) {
        renameSync(join(dir, name), join(dir, `.${name}`))
        mkdirSync(join(dir, name, "New"), { recursive: true })
        writeFileSync(join(dir, name, "New/c.md"), "- c >> card\n")
      }
      // While watches begin and end, macOS loses the event of the other one.
      change("Physics")
      await waitFor(() => paths().join() === "Chem/New/c.md,Physics/New/c.md" && listeners.has(join(dir, "Physics/New")))

      // The same folder with other permissions is not watched again.
      listeners.delete(join(dir, "Physics/New"))
      chmodSync(join(dir, "Physics"), 0)
      change("Physics")
      await new Promise((r) => setTimeout(r, 400))
      chmodSync(join(dir, "Physics"), 0o700)
      expect(listeners.has(join(dir, "Physics/New"))).toBe(false)
    } finally {
      spy.mockRestore()
      syncBuiltinESMExports()
    }
  })

  it("notices changes when it has to poll for them", async () => {
    vi.stubEnv("CHOKIDAR_USEPOLLING", "1")
    const dir = vaultWith({ "Bio/Cell.md": CARD, "Physics/Atom.md": "- Atom >> Nucleus\n" })
    const v = await open(dir, true)
    await new Promise((r) => setTimeout(r, 500))
    appendFileSync(join(dir, "Bio/Cell.md"), "- Ribosome >> Protein\n")
    rmSync(join(dir, "Physics"), { recursive: true })
    await waitFor(() => v.cards().map((c) => c.path).join() === "Bio/Cell.md,Bio/Cell.md")
  })

  it("has the cards that are added to a folder after another one took its place", async () => {
    const dir = vaultWith({ "Bio/Sub/a.md": CARD })
    const v = await open(dir, true)
    const paths = () => v.cards().map((c) => c.path)
    renameSync(join(dir, "Bio"), join(dir, "Old"))
    cpSync(join(dir, "Old"), join(dir, "Bio"), { recursive: true })
    writeFileSync(join(dir, "Old/Sub/a.md"), "- old >> card\n")
    await waitFor(() => paths().includes("Old/Sub/a.md"))
    // Whatever the change itself still sets off is over by then.
    await new Promise((r) => setTimeout(r, 300))
    writeFileSync(join(dir, "Bio/Sub/later.md"), "- later >> card\n")
    await waitFor(() => paths().includes("Bio/Sub/later.md"))
  })

  it("writes to the file that a link leads to, and the link stays", async () => {
    const dir = vaultWith({ "Bio/Inbox.md": "a\n" })
    const [file, link] = [join(dir, "Bio/Inbox.md"), join(dir, "Inbox.md")]
    symlinkSync(file, link)
    const v = await open(dir)
    await v.append("Inbox.md", "b")
    await v.write("Inbox.md", `${v.read("Inbox.md").content}c\n`)
    expect(readFileSync(file, "utf8")).toBe("a\nb\nc\n")
    // The new name would get a copy.
    await expect(v.rename("Inbox.md", "Start.md")).rejects.toThrow("Invalid path")
    expect(readlinkSync(link)).toBe(file)
    rmSync(file)
    await expect(v.append("Inbox.md", "d")).rejects.toThrow("ENOENT")
    expect(readlinkSync(link)).toBe(file)
  })

  it("notices changes in a vault that is opened through a link", async () => {
    const dir = vaultWith({ "Bio/Cell.md": "" })
    const link = join(vaultWith({}), "link")
    symlinkSync(dir, link)
    const v = await open(link, true)
    writeFileSync(join(dir, "Bio/Cell.md"), CARD)
    writeFileSync(join(dir, ".fermate/reviews.jsonl"), reviewLine("a", "2026-10-01"))
    await waitFor(() => v.state(KEY)?.history.length === 1 && v.cards().length === 1)
  })

  it("undo removes the last review from the schedule", async () => {
    const dir = copyDemo()
    const v = await open(dir)
    const c = await v.grade(v.cards()[0].key, 4)
    await v.grade(c.key, 1)
    expect(v.state(c.key)?.history).toHaveLength(2)
    expect((await v.undo())?.key).toBe(c.key)
    expect(v.state(c.key)?.history.map((h) => h.rating)).toEqual([4])
    const reopened = await open(dir)
    expect(reopened.state(c.key)?.history.map((h) => h.rating)).toEqual([4])
  })

  it("counts an answer once that is sent again", async () => {
    const dir = vaultWith({ "Bio.md": "- Nucleus >> DNA\n" })
    const v = await open(dir)
    const { key } = v.cards()[0]
    const send = (vault: Vault) => vault.grade(key, 3, { id: "r1", reps: 0 })
    const [first, second] = await Promise.all([send(v), send(v)])
    expect(second.key).toBe(first.key)
    // Also when the server was started again in between.
    expect(await send(await open(dir))).toMatchObject({ key: first.key, reps: 1 })
    expect(readFileSync(join(dir, ".fermate/reviews.jsonl"), "utf8").trim().split("\n")).toHaveLength(1)
  })

  it("refuses the grade of a card that was graded since it was shown", async () => {
    const dir = vaultWith({ "Bio.md": CARD })
    const [v, other] = [await open(dir), await open(dir)]
    await other.grade(KEY, 3)
    await expect(v.grade(KEY, 1, { reps: 0 })).rejects.toThrow(GradedError)
    expect(v.state(KEY)?.history.map((h) => h.rating)).toEqual([3])
    await v.grade(KEY, 1, { reps: 1 })
    expect(v.state(KEY)?.history.map((h) => h.rating)).toEqual([3, 1])
  })

  it("undoes the review it is asked to, once", async () => {
    const dir = vaultWith({ "Bio.md": CARD })
    const v = await open(dir)
    await v.grade(KEY, 3, { id: "mine" })
    await v.grade(KEY, 1, { id: "later" })
    expect(await v.undo("unknown")).toBeUndefined()
    expect([await v.undo("mine"), await v.undo("mine")]).toEqual([{ key: KEY }, { key: KEY }])
    expect(v.state(KEY)?.history.map((h) => h.rating)).toEqual([1])
    expect(readFileSync(join(dir, ".fermate/reviews.jsonl"), "utf8").trim().split("\n")).toHaveLength(3)
  })

  it("takes back an answer that was sent right before, also if its card had no id yet", async () => {
    const v = await open(vaultWith({ "a.md": `${CARD}- New >> card\n`, "b.md": "- Other >> card\n", ".fermate/reviews.jsonl": reviewLine("before", "2026-10-19") }))
    for (const [path, id] of [["a.md"], ["b.md", "sent"]]) {
      const card = () => v.cards().findLast((c) => c.path === path)!
      const [, undone] = await Promise.all([v.grade(card().key, 1, { id }), v.undo(id)])
      expect(undone).toEqual({ key: card().key })
      expect([v.state(card().key), v.state(KEY)?.history.length]).toEqual([undefined, 1])
    }
  })

  it("replays reviews imported out of order", async () => {
    const dir = copyDemo()
    const v = await open(dir)
    const key = v.cards().find((c) => c.blockId)!.key
    const at = (d: number) => new Date(2026, 8, d, 12).toISOString()
    for (const d of [10, 1, 5]) await v.importReviews([{ id: `x${d}`, key, rating: 3, ts: at(d) }])
    expect(v.state(key)?.history.map((h) => new Date(h.ts).getDate())).toEqual([1, 5, 10])
  })

  it("opens and schedules with log lines that are JSON but no reviews", async () => {
    const dir = copyDemo()
    const { key } = (await open(dir)).cards().find((c) => c.blockId)!
    const review = { id: "ok", key, rating: 3, ts: "2026-10-19T08:12:44.120Z" }
    const broken = [null, 5, { ...review, rating: 0 }, { ...review, rating: "3" }, { ...review, ts: undefined }, { ...review, ts: "2026-02-30T08:00:00Z" }, { ...review, id: undefined }]
    Object.assign(review, { ms: {}, src: [] })
    writeFileSync(join(dir, ".fermate/reviews.jsonl"), [...broken, review].map((e) => `${JSON.stringify(e)}\n`).join(""))
    const v = await open(dir)
    expect(v.state(key)?.history.map((h) => h.id)).toEqual(["ok"])
    expect(v.due().map((c) => c.key)).toContain(key)
  })

  it("opens with a log of 300,000 reviews", async () => {
    const dir = copyDemo()
    mkdirSync(join(dir, ".fermate"))
    const start = Date.UTC(2020, 0, 1)
    const review = (_: unknown, i: number) => `${JSON.stringify({ id: `r${i}`, key: `g-${i % 10_000}:f`, rating: 3, ts: new Date(start + i * 600_000).toISOString() })}\n`
    writeFileSync(join(dir, ".fermate/reviews.jsonl"), Array.from({ length: 300_000 }, review).join(""))
    const v = await open(dir)
    expect(v.reviewEntries()).toHaveLength(300_000)
    expect(v.state("g-9999:f")?.history).toHaveLength(30)
  }, 60_000)

  it("keeps the next review when a crash left half a line", async () => {
    const dir = copyDemo()
    const log = join(dir, ".fermate/reviews.jsonl")
    const v = await open(dir)
    const { key } = v.cards().find((c) => c.blockId)!
    const first = JSON.stringify({ id: "first", key, rating: 3, ts: "2026-10-19T08:00:00Z" })
    const torn = `{"id":"torn","key":"g-ä`
    for (const [before, reviews] of [[Buffer.from(torn).subarray(0, -1), 1], [first, 2]] as const) {
      writeFileSync(log, before)
      await v.grade(key, 3)
      expect(v.state(key)?.history).toHaveLength(reviews)
      expect(readFileSync(log).subarray(0, before.length)).toEqual(Buffer.from(before))
    }
  })

  it("has reviews, notes and the names of new files and folders on the disk before it reports them", async () => {
    const dir = vaultWith({ "Bio/a.md": "- a >> b\n" })
    const log = ".fermate/reviews.jsonl"
    const v = await open(dir)
    let flushed: number[] = []
    const inode = (path: string) => statSync(join(dir, path)).ino
    const notFlushed = async (change: () => unknown, ...paths: string[]) => {
      flushed = []
      await change()
      return paths.filter((path) => !flushed.includes(inode(path)))
    }
    const spy = vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => void flushed.push(fstatSync(fd).ino))
    syncBuiltinESMExports()
    try {
      expect(await notFlushed(() => v.grade(v.cards()[0].key, 3), "Bio/a.md", "Bio", log, ".fermate", "")).toEqual([])
      expect(await notFlushed(() => v.grade(v.cards()[0].key, 3), log)).toEqual([])
      expect(await notFlushed(() => v.undo(), log)).toEqual([])
      expect(await notFlushed(() => v.create("New/Sub/c", ""), "New/Sub/c.md", "New/Sub", "New", "")).toEqual([])
      expect(await notFlushed(() => v.renameFolder("Bio", "Chem/Bio"), "Chem", "")).toEqual([])
      expect(await notFlushed(() => v.trash("New/Sub/c.md"), "New/Sub", ".trash/New/Sub", ".trash/New", ".trash", "")).toEqual([])
      // Many files at once do not flush their folder again for each of them.
      await notFlushed(() => applyPlan(v, { ...emptyPlan(), files: ["a", "b", "c"].map((name) => ({ path: `Import/${name}.md`, content: "" })) }))
      expect(flushed.filter((ino) => ino === inode("Import"))).toHaveLength(1)
    } finally {
      spy.mockRestore()
      syncBuiltinESMExports()
    }
  })

  it.each<[string, (v: Vault) => unknown, string, number]>([
    ["a review", (v) => v.grade(KEY, 3, { id: "r1", reps: 1 }), '"id":"r1"', 2],
    ["a review without an id", (v) => v.grade(KEY, 3, { src: "mcp" }), '"src":"mcp"', 2],
    ["an undo", (v) => v.undo("first"), '"undo":"first"', 0],
    ["an import", (v) => v.importReviews([{ id: "anki-1", key: KEY, rating: 3, ts: "2026-10-05T08:00:00Z" }]), '"id":"anki-1"', 2],
  ])("writes %s again that did not reach the disk, and counts it once", async (_, send, line, reviews) => {
    const dir = vaultWith({ "a.md": CARD })
    const v = await open(dir)
    await v.grade(KEY, 3, { id: "first" })
    const fail = () => {
      throw diskError("EIO")
    }
    await withFlush(fail, () => expect((async () => send(v))()).rejects.toThrow("EIO"))
    // The system forgets what it could not write, so only what is written after the error gets there.
    const { size } = statSync(join(dir, ".fermate/reviews.jsonl"))
    let onDisk = ""
    await withFlush(() => void (onDisk = readFileSync(join(dir, ".fermate/reviews.jsonl")).toString("utf8", size)), () => send(v))
    expect(onDisk).toContain(line)
    expect(v.state(KEY)?.history ?? []).toHaveLength(reviews)
    expect((await open(dir)).state(KEY)).toEqual(v.state(KEY))
  })

  it("keeps a note in its place until the name of its copy is on the disk, unless folders cannot be flushed", async () => {
    const dir = vaultWith({ "a.md": CARD, ".trash/old.md": "" })
    const v = await open(dir)
    const failForFolders = (code: string) => (fd: number) => {
      if (fstatSync(fd).isDirectory()) throw diskError(code)
    }
    for (const code of ["EIO", "ENOSPC"]) {
      await withFlush(failForFolders(code), () => expect(v.trash("a.md")).rejects.toThrow(code))
      await withFlush(failForFolders(code), () => expect(v.rename("a.md", "b.md")).rejects.toThrow(code))
      expect([readdirSync(dir), readdirSync(join(dir, ".trash"))]).toEqual([[".fermate", ".trash", "a.md"], ["old.md"]])
    }
    await withFlush(failForFolders("EINVAL"), () => v.rename("a.md", "b.md"))
    expect(v.cards().map((c) => c.path)).toEqual(["b.md"])
  })

  it("counts one of the grades that two programs give a card at once", async () => {
    const dir = vaultWith({ "a.md": CARD })
    const script = `import { Vault } from ${JSON.stringify(join(import.meta.dirname, "vault.ts"))}
      const v = await Vault.open(process.argv[1])
      for (let reps = 0; reps < 500; reps++) {
        await v.grade("${KEY}", 3, { id: reps + " " + process.pid, reps }).catch((e) => {
          if (!e.message.startsWith("Already graded")) throw e
        })
      }
      await v.close()`
    const run = () => once(spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, dir], { stdio: "inherit" }), "exit")
    expect(await Promise.all([run(), run()])).toEqual([[0, null], [0, null]])
    const graded = (await open(dir)).reviewEntries().map((e) => Number.parseInt(e.id))
    expect(graded).toEqual(Array.from({ length: 500 }, (_, reps) => reps))
  }, 120_000)

  it("counts every line with a byte order mark and without a last line ending", async () => {
    const line = (id: string, day: number) => reviewLine(id, `2026-10-0${day}`)
    const dir = vaultWith({ "Bio.md": CARD, ".fermate/reviews.jsonl": `\uFEFF${line("a", 1)}${line("b", 2).trimEnd()}` })
    const append = (text: string) => appendFileSync(join(dir, ".fermate/reviews.jsonl"), text)
    const v = await open(dir)
    const history = () => v.state(KEY)?.history.map((h) => h.id)
    expect(history()).toEqual(["a", "b"])

    append("\n")
    v.loadReviews()
    append(line("c", 3).slice(0, 40))
    expect(v.loadReviews()).toBe(false)
    append(line("c", 3).slice(40).trimEnd())
    expect(v.loadReviews()).toBe(true)
    expect(history()).toEqual(["a", "b", "c"])
    append(`\r\n${line("d", 4)}`)
    v.loadReviews()
    append(line("e", 5).trimEnd())
    expect(await v.undo()).toEqual({ key: KEY })
    expect(history()).toEqual(["a", "b", "c", "d"])
    // Another program that adds to a line breaks it.
    append(line("f", 6).trimEnd())
    v.loadReviews()
    append(line("g", 7))
    v.loadReviews()
    expect(v.state(KEY)).toEqual((await open(dir)).state(KEY))
  })

  it("knows what another program has just logged when it undoes and imports", async () => {
    const dir = vaultWith({ "Bio.md": CARD })
    const [v, other] = [await open(dir), await open(dir)]
    await v.grade(KEY, 3)
    await v.grade(KEY, 3)
    other.loadReviews()
    await v.undo()
    await other.undo()
    expect(other.state(KEY)).toBeUndefined()

    const review = { id: "anki-1", key: KEY, rating: 3 as const, ts: "2026-10-05T08:00:00Z" }
    expect(await v.importReviews([review])).toBe(1)
    expect(await other.importReviews([review])).toBe(0)
  })

  it("makes a card due when the button said, also after a clock that was ahead", async () => {
    // The phone is five minutes ahead.
    const phone = (id: string, time: string) => `${JSON.stringify({ id, key: KEY, rating: 1, ts: `2026-10-19T${time}:00Z` })}\n`
    const dir = vaultWith({ "Bio.md": CARD, ".fermate/reviews.jsonl": phone("phone", "10:05") })
    const v = await open(dir)
    const now = new Date("2026-10-19T10:02:00Z")
    const shown = v.due({ now })[0].intervals[3]
    expect((await v.grade(KEY, 3, { now })).due).toBe(shown)
    // Also when the phone has only just logged.
    appendFileSync(join(dir, ".fermate/reviews.jsonl"), phone("later", "10:20"))
    await v.grade(KEY, 3, { now })
    expect(v.state(KEY)?.history.map((h) => h.id).indexOf("later")).toBe(2)
    expect(v.state(KEY)).toEqual((await open(dir)).state(KEY))
  })

  // Root reads every file.
  it.skipIf(process.getuid?.() === 0)("changes nothing when a conflict copy cannot be read", async () => {
    const dir = vaultWith({ "Bio.md": CARD, ".fermate/reviews.jsonl": reviewLine("a", "2026-10-01") + reviewLine("b", "2026-10-10") })
    const v = await open(dir)
    const copy = join(dir, ".fermate/reviews (copy).jsonl")
    writeFileSync(copy, reviewLine("x", "2026-10-02"))
    chmodSync(copy, 0)
    expect(() => v.loadReviews()).toThrow("EACCES")
    rmSync(copy)
    v.loadReviews()
    appendFileSync(join(dir, ".fermate/reviews.jsonl"), reviewLine("older", "2026-10-05"))
    v.loadReviews()
    expect(v.state(KEY)).toEqual((await open(dir)).state(KEY))
  })

  it("gives a note as many new cards as its course needs before the exam", async () => {
    const cards = (name: string, count: number) => Array.from({ length: count }, (_, n) => `- ${name}${n} >> b ^g-${name}${n}\n`).join("")
    const v = await open(vaultWith({ "Bio/course.md": "---\nexam: 2026-10-31\nnew_per_day: 1\n---\n", "Bio/Cards.md": cards("a", 10), "Bio/Other.md": cards("c", 90) }))
    const now = new Date(2026, 9, 19, 12)
    const counts = () => [undefined, "Bio/Cards.md"].map((path) => v.due({ now, path }).length)
    expect(counts()).toEqual([10, 10])
    // Whoever opens a note asks for its cards, whatever was learned in others.
    for (const n of [0, 1, 2]) await v.grade(`g-c${n}:f`, 4, { now })
    expect(counts()).toEqual([7, 10])
  })

  it("counts only the reviews of a course in its statistics", async () => {
    const review = (id: string, key: string, rating: number, day: string) => `${JSON.stringify({ id, key, rating, ts: `${day}T08:00:00Z` })}\n`
    const other = "g-bbbbbb:f"
    const log = [review("a", KEY, 4, "2026-10-01"), review("b", other, 4, "2026-10-01"), review("c", KEY, 1, "2026-10-15"), review("d", other, 3, "2026-10-15")]
    const v = await open(vaultWith({ "Bio/course.md": "", "Bio/Cell.md": CARD, "Physics.md": "- Proton >> positive ^g-bbbbbb\n", ".fermate/reviews.jsonl": log.join("") }))
    const now = new Date("2026-10-15T09:00:00Z")
    expect(v.stats(undefined, now)).toMatchObject({ reviewsToday: 2, retention: 0.5 })
    expect(v.stats("Bio", now)).toMatchObject({ reviewsToday: 1, retention: 0 })
  })

  it("schedules the same after an append as after opening", async () => {
    const dir = copyDemo()
    const log = join(dir, ".fermate/reviews.jsonl")
    const { key } = (await open(dir)).cards().find((c) => c.blockId)!
    const review = (id: string, ts: string) => `${JSON.stringify({ id, key, rating: 3, ts })}\n`
    const first = review("first", "2026-10-19T09:00:00Z")
    const undo = `${JSON.stringify({ id: "u", undo: "later", ts: "2026-10-21T09:00:00Z" })}\n`
    const cases = {
      "earlier in another zone": [first, first + review("zone", "2026-10-19T10:00:00+05:00")],
      "undone before it arrives": [first + undo, first + undo + review("later", "2026-10-20T09:00:00Z")],
      "replaced by a folder sync": [first, review("other", "2026-10-18T09:00:00Z") + first],
    }
    for (const [name, [before, after]] of Object.entries(cases)) {
      writeFileSync(log, before)
      const v = await open(dir)
      writeFileSync(log, after)
      v.loadReviews()
      expect(v.state(key), name).toEqual((await open(dir)).state(key))
    }
  })

  it("counts the reviews in conflict copies once on both devices", async () => {
    const roots = [copyDemo(), copyDemo()]
    const [a, b] = [await open(roots[0], true), await open(roots[1], true)]
    const { key } = a.cards().find((c) => c.blockId)!
    const read = (root: string, name = "reviews.jsonl") => readFileSync(join(root, ".fermate", name), "utf8")
    const history = (v: Vault) => v.state(key)?.history.map((h) => h.ts)

    let day = 1
    const counted: number[] = []
    const grade = async (v: Vault, rating: 1 | 3) => {
      const now = new Date(Date.UTC(2026, 9, day++))
      await v.grade(key, rating, { now })
      counted.push(now.getTime())
    }
    const undo = async (v: Vault) => {
      await v.undo()
      counted.pop()
    }
    await grade(a, 3)
    await grade(a, 3)
    writeFileSync(join(roots[1], ".fermate/reviews.jsonl"), read(roots[0]))
    await expect.poll(() => history(b), { timeout: 4000 }).toEqual(counted)

    await undo(b)
    const copies = ["reviews.sync-conflict-20261001-120000-ABCDEFG.jsonl", "reviews (conflicted copy).jsonl"]
    for (const [i, name] of copies.entries()) {
      for (const v of [a, b]) {
        await grade(v, 3)
        await grade(v, 1)
        await undo(v)
      }
      const [kept, copy] = [read(roots[i]), read(roots[1 - i])]
      for (const [root, v] of [[roots[0], a], [roots[1], b]] as const) {
        writeFileSync(join(root, ".fermate", name), copy)
        if (read(root) !== kept) writeFileSync(join(root, ".fermate/reviews.jsonl"), kept)
        await expect.poll(() => history(v), { timeout: 4000 }).toEqual(counted)
        expect(v.state(key)).toEqual((await open(root)).state(key))
      }
      await grade(a, 1)
      await undo(a)
      expect(history(a)).toEqual(counted)
      expect(read(roots[0]).startsWith(kept)).toBe(true)
      expect(read(roots[0], name)).toBe(copy)
    }
  })

  it.each([
    { zone: "Europe/Berlin", dueToday: true },
    { zone: "UTC", dueToday: false },
  ])("keeps the queue in $zone when a device with a clock ahead has just reviewed", async ({ zone, dueToday }) => {
    vi.stubEnv("TZ", zone)
    const v = await open(copyDemo())
    const { key } = await v.grade(v.cards()[0].key, 1, { now: new Date("2026-10-20T00:00:05Z") })
    const queue = (at: string) => v.due({ now: new Date(at) }).map((c) => c.key)
    const before = queue("2026-10-19T23:59:55Z")
    expect(before.length).toBeGreaterThan(1)
    expect(before.includes(key)).toBe(dueToday)
    expect(queue("2026-10-20T00:00:00Z")).toContain(key)
  })

  it("schedules a review from before those in a conflict copy", async () => {
    const dir = vaultWith({
      "Bio.md": CARD,
      ".fermate/reviews.jsonl": reviewLine("laptop", "2026-10-01"),
      ".fermate/reviews (conflicted copy).jsonl": reviewLine("phone", "2026-10-10"),
    })
    const v = await open(dir)
    await v.importReviews([{ id: "anki", key: KEY, rating: 3, ts: "2026-10-05T08:00:00Z" }])
    expect(v.state(KEY)?.history.map((h) => h.id)).toEqual(["laptop", "anki", "phone"])
    expect(v.state(KEY)).toEqual((await open(dir)).state(KEY))
  })

  it("keeps running next to a conflict copy it may not read", async () => {
    const dir = vaultWith({ "Bio.md": CARD, ".fermate/reviews.jsonl": reviewLine("a", "2026-10-01") })
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    await open(dir, true)
    writeFileSync(join(dir, ".fermate/reviews (conflicted copy).jsonl"), "", { mode: 0 })
    appendFileSync(join(dir, ".fermate/reviews.jsonl"), reviewLine("b", "2026-10-02"))
    // Root reads every file, so nothing fails there.
    if (process.getuid?.() !== 0) await expect.poll(() => errors.mock.calls.length, { timeout: 4000 }).toBeGreaterThan(0)
    errors.mockRestore()
  })

  it.each([
    ["a.md", "b.md"],
    ["b.md", "a.md"],
  ])("keeps the cards of a note that another program moves from %s to %s", async (from, to) => {
    const dir = vaultWith({ [from]: CARD })
    await (await open(dir)).close()
    vaults.pop()
    renameSync(join(dir, from), join(dir, to))
    const v = await open(dir, true)
    expect(v.cards().map((c) => c.path)).toEqual([to])
    renameSync(join(dir, to), join(dir, "c.md"))
    await expect.poll(() => v.cards().map((c) => c.path), { timeout: 4000 }).toEqual(["c.md"])
  })

  it("counts a card in a copied note once and keeps it without the original", async () => {
    const v = await open(vaultWith({ "a.md": CARD, "b.md": CARD }))
    expect(v.cards().map((c) => c.path)).toEqual(["a.md"])
    await v.trash("a.md")
    expect(v.cards().map((c) => c.path)).toEqual(["b.md"])
  })

  it("answers the same after an edit as after opening", async () => {
    const dir = vaultWith({
      "B copy.md": `---\naliases: DNA\n---\n#b\n\n${CARD}`,
      "a.md": `---\naliases: DNA\n---\n#a\n\n${CARD}`,
    })
    const v = await open(dir)
    const { content } = v.read("a.md")
    await v.write("a.md", "")
    await v.write("a.md", content)
    const answers = (v: Vault) => [v.cards()[0].path, v.locateBlock("g-aaaaaa")?.path, v.resolve("DNA"), v.tags(), v.search("nucleus").map((h) => h.path)]
    expect(answers(v).slice(0, 2)).toEqual(["a.md", "a.md"])
    expect(answers(v)).toEqual(answers(await open(dir)))
  })

  it("links to a folder, not to one whose name only ends the same", async () => {
    const v = await open(vaultWith({ "Microbio/Cell.md": "", "Biology/bio/Cell.md": "" }))
    expect(v.resolve("bio/Cell")).toBe("Biology/bio/Cell.md")
  })

  it("opens next to a file whose name is not valid UTF-8", async ({ skip }) => {
    const dir = vaultWith({ "a.md": "a" })
    const name = (end: string) => Buffer.concat([Buffer.from(`${dir}/`), Buffer.from(`Größe${end}`, "latin1")])
    try {
      writeFileSync(name(".md"), "b")
      mkdirSync(name(""))
    } catch {
      skip("macOS refuses such names")
    }
    expect((await open(dir)).files().map((f) => f.path)).toEqual(["a.md"])
  })

  it("indexes 5,000 notes in seconds", async () => {
    const body = "- a\n".repeat(20)
    const dir = vaultWith(Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`${i}.md`, body])))
    const start = Date.now()
    await open(dir)
    expect(Date.now() - start).toBeLessThan(15_000)
  }, 120_000)

  it("schedules a card for the course its note was moved to", async () => {
    const dir = vaultWith({
      "Bio/course.md": "---\nexam: 2026-10-12\n---\n",
      "Bio/Cell.md": CARD,
      "Chemistry/course.md": "",
      ".fermate/reviews.jsonl": ["2026-10-01", "2026-10-02", "2026-10-06"].map((day) => reviewLine(day, day)).join(""),
    })
    const v = await open(dir)
    const before = v.state(KEY)
    await v.rename("Bio/Cell.md", "Chemistry/Cell.md")
    expect(v.state(KEY)).not.toEqual(before)
    expect(v.state(KEY)).toEqual((await open(dir)).state(KEY))
  })

  it("keeps every link to a renamed note and leaves those to others with its name", async () => {
    const dir = vaultWith({
      "Biology/bio/Cell.md": "[[#Core]], [[Cell#Core]]\n",
      "Prison/Cell.md": "",
      "Prison/Guard.md": "[[Cell]], ![[bio/Cell#Core|that one]], [[ Biology/bio/cell.md ]]\n",
    })
    const v = await open(dir)
    await v.rename("Biology/bio/Cell.md", "Biology/bio/Zelle")
    expect(v.read("Biology/bio/Zelle.md").content).toBe("[[#Core]], [[Zelle#Core]]\n")
    expect(v.read("Prison/Guard.md").content).toBe("[[Cell]], ![[Zelle#Core|that one]], [[Zelle]]\n")
  })

  it("keeps Markdown links, links in properties and those that a move would give to another file", async () => {
    const dir = vaultWith({
      "Bio/course.md": "",
      "Chem/course.md": "",
      "Bio/Cell.md": "[[course]], [a](course.md#Exam), [b](Bio/Guard.md) and `[[course]]`\n",
      "Bio/Guard.md": "---\nup: '[[Cell]]'\nsee: the [[Cell]]\n---\n[a](Cell.md#Core) `[b](Cell.md)`\n",
      "Chem/Acid.md": "[a](./Bio/Cell.md#README.md) ![[Bio/Cell|b]]\n",
      "Gone.md": "[[Cell]]\n",
    })
    const v = await open(dir)
    rmSync(join(dir, "Gone.md"))
    const before = snapshot(dir)
    // The second one would make the text without quotes a mapping, and YAML could read none of the properties. Other programs would take the third one for the file `C` in the links of Chem/Acid.md.
    for (const name of ["Chem/a|b", "Chem/the: cell", "Chem/C# cell"]) {
      await expect(v.rename("Bio/Cell.md", name)).rejects.toThrow(`Invalid path: ${name}.md would break a link in Bio/Guard.md`)
      expect(snapshot(dir)).toEqual(before)
    }

    const { updated } = await v.rename("Bio/Cell.md", "Chem/100% (new) cell")
    expect(snapshot(dir).has("Gone.md")).toBe(false)
    expect(updated).toEqual(["Chem/100% (new) cell.md", "Bio/Guard.md", "Chem/Acid.md"])
    expect(updated.map((path) => v.read(path).content)).toEqual([
      "[[Bio/course]], [a](../Bio/course.md#Exam), [b](Bio/Guard.md) and `[[course]]`\n",
      "---\nup: '[[100% (new) cell]]'\nsee: the [[100% (new) cell]]\n---\n[a](../Chem/100%25%20%28new%29%20cell.md#Core) `[b](Cell.md)`\n",
      "[a](100%25%20%28new%29%20cell.md#README.md) ![[100% (new) cell|b]]\n",
    ])
  })

  it("finds and keeps links as other programs write them", async () => {
    const links = [
      "[a](../Bio/Cell.md#Core)",
      "| [[Cell\\|b]] | ![[Cell#Core\\|c]] |",
      "[d](<../Bio/My cell.md>)",
      `- [e](../Bio/Cell.md "The 'cell' (1)") and [f]( <Bio/Cell.md#a b> 'x' )`,
      "([g](../Bio/Cell.pdf#page=2)) ![h](../Bio/My%20cell%20(1).pdf (x))",
      "[web](https://example.com/Cell.pdf) $P[X](t)$",
    ]
    const dir = vaultWith({ "Bio/Cell.md": "", "Bio/Cell.pdf": "", "Bio/My cell.md": "", "Bio/My cell (1).pdf": "", "Chem/Cell.md": "", "t.md": "", "Notes/a.md": links.join("\n") })
    const v = await open(dir)
    const lines = (...paths: string[]) => paths.map((path) => v.backlinks(path).map((l) => l.line))
    expect(lines("Bio/Cell.md", "Bio/My cell.md", "Bio/Cell.pdf", "Bio/My cell (1).pdf")).toEqual([[0, 1, 3], [2], [4], [4]])
    expect(lines("Chem/Cell.md", "t.md")).toEqual([[], []])

    await v.rename("Notes/a.md", "Bio/Notes/a.md")
    await v.rename("Bio/Cell.md", "Bio/Notes/<b> cell.md")
    await v.rename("t.md", "time.md")
    await v.renameFolder("Bio", "Life")
    await v.rename("Life/Cell.pdf", "Cell.pdf")
    await v.rename("Life/My cell.md", "Chem/My cell.md")
    expect(v.read("Life/Notes/a.md").content.split("\n")).toEqual([
      "[a](%3Cb%3E%20cell.md#Core)",
      "| [[<b> cell\\|b]] | ![[<b> cell#Core\\|c]] |",
      "[d](<../../Chem/My%20cell.md>)",
      `- [e](%3Cb%3E%20cell.md "The 'cell' (1)") and [f]( <%3Cb%3E%20cell.md#a b> 'x' )`,
      "([g](../../Cell.pdf#page=2)) ![h](../My%20cell%20%281%29.pdf (x))",
      "[web](https://example.com/Cell.pdf) $P[X](t)$",
    ])
    expect(lines("Life/Notes/<b> cell.md", "Chem/My cell.md", "Cell.pdf", "Life/My cell (1).pdf")).toEqual([[0, 1, 3], [2], [4], [4]])
  })

  it("keeps links in notes that have them only in their properties", async () => {
    const dir = vaultWith({
      "Bio/course.md": "",
      "Chem/course.md": "",
      "Bio/Cell.md": '---\nup: "[[course]]"\n---\n',
      "Index.md": '---\nparts:\n  - "[[Cell|the cell]]"\n  - "[x](Bio/Cell.md)"\n---\n',
    })
    const v = await open(dir)
    const { updated } = await v.rename("Bio/Cell.md", "Chem/Zelle.md")
    expect(updated.map((path) => [path, v.read(path).content])).toEqual([
      ["Chem/Zelle.md", '---\nup: "[[Bio/course]]"\n---\n'],
      ["Index.md", '---\nparts:\n  - "[[Zelle|the cell]]"\n  - "[x](Chem/Zelle.md)"\n---\n'],
    ])
    expect(v.backlinks("Chem/Zelle.md").map(({ path, line, text }) => [path, line, text])).toEqual([
      ["Index.md", 2, '- "[[Zelle|the cell]]"'],
      ["Index.md", 3, '- "[x](Chem/Zelle.md)"'],
    ])
  })

  it("reads and keeps links in properties like YAML does", async () => {
    const before = String.raw`---
title: Crohn's ${"`"}a
up: '[[Crohn''s disease]]'
see: ['it''s [[Cell]]', "[[Cell|\"b\"]]", [[Cell]]] # it's
more: "\xC4 🧠 [[Cell]] \
  [[Crohn's disease#a]]"
aliases: ['${"`"}', DNA]
---
`
    const folded = String.raw`---
up:
  - "[[\xC4pfel
    und Zellen]]"
  - '[x](<Bio/Crohn''s disease.md>)'
---
`
    const dir = vaultWith({
      "Bio/Crohn's disease.md": "",
      "Bio/Äpfel und Zellen.md": "",
      "Cell.md": "",
      "a.md": before.replaceAll("\n", "\r\n"),
      "b.md": folded,
    })
    const v = await open(dir)
    const lines = (path: string) => v.backlinks(path).map((l) => `${l.path}:${l.line}`)
    expect(lines("Bio/Crohn's disease.md")).toEqual(["a.md:2", "a.md:5", "b.md:4"])
    expect(lines("Bio/Äpfel und Zellen.md")).toEqual(["b.md:2"])
    expect(lines("Cell.md")).toEqual(["a.md:3", "a.md:4"])

    await v.rename("Cell.md", `The "cell's" core`)
    await v.rename("Bio/Crohn's disease.md", "Bio/Crohn")
    await v.rename("Bio/Äpfel und Zellen.md", "Bio/Äpfel")
    const after = String.raw`---
title: Crohn's ${"`"}a
up: '[[Crohn]]'
see: ['it''s [[The "cell''s" core]]', "[[The \"cell's\" core|\"b\"]]", [[The "cell's" core]]] # it's
more: "\xC4 🧠 [[The \"cell's\" core]] \
  [[Crohn#a]]"
aliases: ['${"`"}', DNA]
---
`
    expect(v.read("a.md").content).toBe(after.replaceAll("\n", "\r\n"))
    expect(v.read("b.md").content).toBe(`---\nup:\n  - "[[Äpfel]]"\n  - '[x](<Bio/Crohn.md>)'\n---\n`)
    expect(v.resolve("DNA")).toBe("a.md")

    await v.rename("Bio/Crohn.md", "Bio/Crohn's")
    expect(v.read("a.md").content.split("\r\n")[2]).toBe("up: '[[Crohn''s]]'")
    expect(lines("Bio/Crohn's.md")).toEqual(["a.md:2", "a.md:5", "b.md:3"])
  })

  it("renames a folder whole or not at all", async () => {
    const dir = vaultWith({
      "Bio/A.md": "[[course]] and [b](Bio/Sub/b.md)\n",
      "Bio/Sub/b.md": CARD,
      "Bio/Z.md": "[[A]]\n",
      "Bio/course.md": "",
      "Biology/A.md": "",
      "Chem/course.md": "[[Bio/course]], [[Biology/A]] and [z](Bio/Z.md)\n",
    })
    mkdirSync(join(dir, "Empty"))
    const v = await open(dir)
    const before = snapshot(dir)
    // The first one would only break the link to `course.md`.
    for (const name of ["a|b", "Chem", "Chem/course.md", "Bio/Sub/Bio", ""]) {
      await expect(v.renameFolder("Bio", name), name).rejects.toThrow("Invalid path")
      expect(snapshot(dir)).toEqual(before)
    }
    // Fails when the links are already changed.
    chmodSync(dir, 0o500)
    const [locked] = await Promise.allSettled([v.renameFolder("Bio", "New")])
    chmodSync(dir, 0o700)
    expect(locked).toMatchObject({ status: "rejected", reason: { code: "EACCES" } })
    expect(snapshot(dir)).toEqual(before)
    // Would only be noticed when the index reads the moved notes.
    chmodSync(join(dir, "Bio/Sub/b.md"), 0)
    const [unreadable] = await Promise.allSettled([v.renameFolder("Bio", "New")])
    chmodSync(join(dir, "Bio/Sub/b.md"), 0o600)
    expect(unreadable).toMatchObject({ status: "rejected", reason: { code: "EACCES" } })
    expect(snapshot(dir)).toEqual(before)
    for (const name of ["Bi", "Empty"]) await expect(v.renameFolder(name, "New")).rejects.toThrow(`Not found: ${name}`)

    const events: unknown[] = []
    v.on("event", (e) => events.push(e))
    // A folder without files is not shown anywhere, so its name counts as free.
    expect((await v.renameFolder("Bio/", "Empty")).moved).toEqual(["Empty/A.md", "Empty/Sub/b.md", "Empty/Z.md", "Empty/course.md"])
    expect([...snapshot(dir)].map(([path, content]) => [path, content.toString()]).toSorted()).toEqual([
      ["Biology/A.md", ""],
      ["Chem/course.md", "[[Empty/course]], [[Biology/A]] and [z](../Empty/Z.md)\n"],
      ["Empty/A.md", "[[course]] and [b](Sub/b.md)\n"],
      ["Empty/Sub/b.md", CARD],
      ["Empty/Z.md", "[[A]]\n"],
      ["Empty/course.md", ""],
    ])
    expect(events).toHaveLength(9)
    expect(v.cards().map((c) => c.path)).toEqual(["Empty/Sub/b.md"])
  })

  it("leaves links to notes and folders with a # in their name alone when another note moves", async () => {
    const link = "[[C#/Basics]] [b](C#/Basics.md)\n"
    const other = "[[C# generics]] [[C# generics|g]]\n"
    const folders = await open(vaultWith({ "C#/Arrays.md": "", "C#/Basics.md": "", "Java/Basics.md": "", "Java/a.md": link }))
    await folders.rename("C#/Arrays.md", "Java/Arrays.md")
    expect(folders.read("Java/a.md").content).toBe(link)
    const names = await open(vaultWith({ "C# basics.md": "", "C# generics.md": "", "b.md": other }))
    await names.rename("C# basics.md", "Intro.md")
    expect(names.read("b.md").content).toBe(other)
    const short = await open(vaultWith({ "C.md": "", "C# basics.md": "", "a.md": "[[C]] [[C#Pointers]]\n" }))
    await short.rename("C# basics.md", "Basics.md")
    expect(short.read("a.md").content).toBe("[[C]] [[C#Pointers]]\n")
  })

  it("keeps the properties of a note readable when the new name has a quotation mark", async () => {
    for (const [name, inSingle, inDouble] of [
      ["Alzheimer's disease", "Alzheimer''s disease", "Alzheimer's disease"],
      ['The "good" one', 'The "good" one', 'The \\"good\\" one'],
    ]) {
      const course = (single: string, double: string, link: string) =>
        `---\nup: '[[${single}]]'\nsee: [Bio's, "[a](../${double.replaceAll(" ", "%20")}.md#Core)"]\nexam: 2027-02-01\naliases: [Neuro]\n---\n[[${link}]]\n`
      const v = await open(vaultWith({ "Alzheimer.md": "", "Bio/course.md": course("Alzheimer", "Alzheimer", "Alzheimer"), "a.md": "[[Neuro]]\n" }))
      await v.rename("Alzheimer.md", name)
      expect(v.read("Bio/course.md").content).toBe(course(inSingle, inDouble, name))
      expect(v.courses[0].exam).toBe("2027-02-01")
      expect(v.resolve("Neuro", "a.md")).toBe("Bio/course.md")
      await v.rename(`${name}.md`, "Dementia")
      expect(v.read("Bio/course.md").content).toBe(course("Dementia", "Dementia", "Dementia"))
    }
  })

  it("refuses a name that YAML would read as something else in the properties of a note", async () => {
    for (const [property, name] of [
      ["up: [[Cell]]", "'Big five' traits"],
      ["title: Notes on [[Cell]] for the exam", "Lecture #3"],
      ["see:\n  - about [[Cell]] now", "Lecture #3"],
      ["title: On [[Cell]]", "Part 1: Cell"],
    ]) {
      const dir = vaultWith({ "Cell.md": "", "a.md": `---\n${property}\nexam: 2027-02-01\n---\n[[Cell]]\n` })
      const before = snapshot(dir)
      await expect((await open(dir)).rename("Cell.md", name)).rejects.toThrow("would break a link in a.md")
      expect(snapshot(dir)).toEqual(before)
    }
    const note = (name: string) => `---\n# [[${name}]]\ntitle: "On [[${name}]], once"\nnote: |\n  '[[${name}]]' is\nup: [[Cells]]\n---\n[[${name}]]\n`
    const v = await open(vaultWith({ "Cell.md": "", "a.md": note("Cell") }))
    await v.rename("Cell.md", "Lecture #3's")
    expect(v.read("a.md").content).toBe(note("Lecture #3's"))
    // YAML reads two links here, but the name is whole for Fermate.
    const list = await open(vaultWith({ "Cell.md": "", "a.md": "---\nup: [[Cell]]\nsee: 'It''s [[Cell]]'\n---\n[[Cell]]\n" }))
    await list.rename("Cell.md", "Newton's, laws")
    expect(list.read("a.md").content).toBe("---\nup: [[Newton's, laws]]\nsee: 'It''s [[Newton''s, laws]]'\n---\n[[Newton's, laws]]\n")
  })

  it("takes a Markdown link for the file next to its note, not for one of the same name at the top", async () => {
    const links = "[up](README.md)\n[up](./README.md)\n"
    const v = await open(vaultWith({ "README.md": "", "Bio/README.md": "", "Bio/Cell.md": links }))
    expect([v.backlinks("README.md").length, v.backlinks("Bio/README.md").length]).toEqual([0, 2])
    expect((await v.rename("README.md", "Start.md")).updated).toEqual([])
    expect(v.read("Bio/Cell.md").content).toBe(links)
    // Nor does a new file at the top take the link.
    expect((await v.rename("Start.md", "README.md")).updated).toEqual([])
    expect(v.read("Bio/Cell.md").content).toBe(links)
  })

  it("keeps Markdown links right for other programs when a folder is renamed", async () => {
    const files = {
      "README.md": "[a](Bio/A.md) [r](Bio/README.md)\n",
      "Bio/README.md": "[a](A.md)\n",
      "Bio/A.md": "[up](README.md) [z](Z.md) [[README]]\n",
      "Bio/Z.md": "[up](README.md#Top)\n",
      "Bio/Sub/README.md": "",
      "Bio/Sub/B.md": "[up](README.md)\n",
    }
    const targets: Record<string, Record<string, string>> = { Neu: {}, "Alt/Neu": { "Alt/README.md": "", "Alt/A.md": "" } }
    for (const [to, there] of Object.entries(targets)) {
      const v = await open(vaultWith({ ...files, ...there }))
      const { moved } = await v.renameFolder("Bio", to)
      const names = Object.keys(files).filter((path) => path.startsWith("Bio/"))
      expect([...moved].sort()).toEqual(names.map((path) => path.replace("Bio", to)).sort())
      for (const path of names) expect(v.read(path.replace("Bio", to)).content).toBe(files[path as keyof typeof files])
      expect(v.read("README.md").content).toBe(`[a](${to}/A.md) [r](${to}/README.md)\n`)
    }
  })

  it("makes the path of a Markdown link relative when its note moves next to the file", async () => {
    const link = "[b](Neu/B.md#Top) [[Neu/B.md]]\n"
    const v = await open(vaultWith({ "Neu/B.md": "", "Neu/C.md": link, "Alt/A.md": link }))
    // Only in the note that moves to another folder.
    await v.rename("Neu/C.md", "Neu/D")
    expect((await v.rename("Alt/A.md", "Neu/A")).updated).toEqual(["Neu/A.md"])
    expect(v.read("Neu/A.md").content).toBe("[b](B.md#Top) [[Neu/B.md]]\n")
    expect(v.read("Neu/D.md").content).toBe(link)
  })

  it("writes a Markdown link to a file next to its note without the folder, even if there is another one of its name", async () => {
    const v = await open(vaultWith({ "README.md": "", "Bio/Start.md": "", "Bio/A.md": "[up](Start.md#Top) [[Start]]\n" }))
    await v.rename("Bio/Start.md", "Bio/README")
    expect(v.read("Bio/A.md").content).toBe("[up](README.md#Top) [[Bio/README]]\n")
    const top = await open(vaultWith({ "Start.md": "", "Bio/README.md": "", "Bio/A.md": "[up](Start.md#Top)\n" }))
    await top.rename("Start.md", "README")
    expect(top.read("Bio/A.md").content).toBe("[up](../README.md#Top)\n")
    expect(top.backlinks("README.md")).toHaveLength(1)
  })

  it("does not take a # in the target of a Markdown link for a part of the name", async () => {
    const note = "[x](C#.md) [y](C#%20basics.md) [z](C.md#Types)\n"
    const v = await open(vaultWith({ "C.md": "", "C# basics.md": "", "a.md": note }))
    expect([v.backlinks("C.md").length, v.backlinks("C# basics.md").length]).toEqual([1, 0])
    await v.rename("C.md", "D")
    expect(v.read("a.md").content).toBe("[x](C#.md) [y](C#%20basics.md) [z](D.md#Types)\n")
    await expect(v.rename("D.md", "D# intro")).rejects.toThrow("Invalid path: D# intro.md would break a link in a.md")
  })

  it("tells where a link leads and what is left of it as the anchor", async () => {
    const v = await open(vaultWith({ "README.md": "", "Bio/README.md": "# Bio\n", "Bio/a.md": "---\naliases: ['C# sharp']\n---\n", "C# basics.md": "# C\n## Types\nint\n## Loops\nfor\n" }))
    expect(v.lead("README.md#Top", "Bio/a.md", true)).toEqual({ path: "Bio/README.md", anchor: "#Top" })
    expect(v.lead("README.md", "Bio/a.md")).toEqual({ path: "README.md", anchor: "" })
    expect(v.lead("C# basics#Types", "Bio/a.md")).toEqual({ path: "C# basics.md", anchor: "#Types" })
    expect(v.lead("c# SHARP#Types", "README.md")).toEqual({ path: "Bio/a.md", anchor: "#Types" })
    expect(v.lead("/README.md", "Bio/a.md", true)).toEqual({ path: "README.md", anchor: "" })
    expect(v.lead("C")).toBe(undefined)
    expect(v.lead("C# basics.md", "Bio/a.md", true)).toBe(undefined)
    expect(preview(v, "C# basics")).toEqual({ path: "C# basics.md", title: "C", markdown: "## Types\nint\n## Loops\nfor" })
    expect(preview(v, "C# basics#Types", "Bio/a.md").markdown).toBe("int")
  })

  it("leaves a link to a note alone when a file with the same name but for .md is renamed", async () => {
    const v = await open(vaultWith({ "Paper.pdf": "", "Paper.pdf.md": "", "a.md": "[notes](Paper.pdf.md) ![[Paper.pdf]]\n" }))
    await v.rename("Paper.pdf", "Script.pdf")
    expect(v.read("a.md").content).toBe("[notes](Paper.pdf.md) ![[Script.pdf]]\n")
    await v.rename("Paper.pdf.md", "Notes")
    expect(v.read("a.md").content).toBe("[notes](Notes.md) ![[Script.pdf]]\n")
    // Without an ending the note comes first.
    const code = await open(vaultWith({ "v1.2/LICENSE": "", "v1.2/LICENSE.md": "" }))
    for (const link of ["LICENSE", "v1.2/LICENSE"]) expect(code.resolve(link)).toBe("v1.2/LICENSE.md")
  })

  it("does not mix up a note with a link in the target of another one", async () => {
    const dir = vaultWith({ "Bio/Cell.md": "", "Bio/[[Bio/Cell]].md": "", "a.md": "[x](Bio/[[Bio/Cell]].md)\n" })
    const before = snapshot(dir)
    await expect((await open(dir)).renameFolder("Bio", "Neu")).rejects.toThrow("Invalid path")
    expect(snapshot(dir)).toEqual(before)
  })

  it("takes no link to a heading of its own note, and an anchor may have a percent sign", () => {
    const targets = (text: string) => extractLinks(text, 0).map((link) => link.target)
    expect(targets("[[#Top]] [[Cell#Top]]")).toEqual(["Cell#Top"])
    expect(targets("[x](My%20Cell.md#100%)")).toEqual(["My Cell.md#100%"])
  })

  it("gives a note a name with a # and finds it by its links", async () => {
    const v = await open(vaultWith({ "C.md": "", "Intro.md": "[[Intro#Loops]]\n", "a.md": "[[C]]\n[[C#Intro]]\n[[Intro]]\n[[Intro #Loops|x]]\n" }))
    await v.rename("Intro.md", "C#Intro")
    expect(v.read("a.md").content).toBe("[[C]]\n[[C.md#Intro]]\n[[C#Intro]]\n[[C#Intro#Loops|x]]\n")
    expect([v.backlinks("C#Intro.md").length, v.backlinks("C.md").length]).toEqual([2, 2])
    await v.rename("C#Intro.md", "Start")
    expect(v.read("Start.md").content).toBe("[[Start#Loops]]\n")
    expect(v.read("a.md").content).toBe("[[C]]\n[[C.md#Intro]]\n[[Start]]\n[[Start#Loops|x]]\n")
    // The name now has the heading of the link in it.
    const same = await open(vaultWith({ "C.md": "", "a.md": "[[C#Intro]]\n" }))
    await same.rename("C.md", "C#Intro")
    expect(same.read("a.md").content).toBe("[[C#Intro#Intro]]\n")
  })

  it("forgets the notes of a folder when a file has taken its place", async () => {
    const dir = vaultWith({ "Bio/Sub/Cell.md": CARD, "a.md": "" })
    const v = await open(dir)
    rmSync(join(dir, "Bio"), { recursive: true })
    writeFileSync(join(dir, "Bio"), "")
    expect(await v.ensureIds("Bio/Sub/Cell.md", [])).toEqual(new Map())
    expect(v.files().map((f) => f.path)).toEqual(["a.md"])
    expect(v.cards()).toEqual([])
  })

  it("keeps notes with a dot in their name notes, and other files what they are", async () => {
    const v = await open(vaultWith({ "Code/LICENSE": "MIT", "Code/a.md": CARD }))
    expect((await v.create("Chapter 1.2", CARD)).path).toBe("Chapter 1.2.md")
    expect((await v.rename("Chapter 1.2.md", "Chapter 1.3")).path).toBe("Chapter 1.3.md")
    expect((await v.renameFolder("Code", "Old 0.9")).moved).toEqual(["Old 0.9/a.md", "Old 0.9/LICENSE"].sort())
  })

  it("writes no note where it would be gone after opening", async () => {
    const dir = vaultWith({ "Bio/a.md": CARD, "Index.md": "[[Bio/a]]\n" })
    symlinkSync(vaultWith({}), join(dir, "Link"))
    symlinkSync("nowhere", join(dir, "gone.md"))
    const v = await open(dir)
    for (const path of ["node_modules/a", ".notes/a", "../a", "Link/a", "gone"]) await expect(v.rename("Bio/a.md", path), path).rejects.toThrow("Invalid path")
    for (const path of ["Link", "Link/Bio"]) await expect(v.renameFolder("Bio", path), path).rejects.toThrow("Invalid path")
    expect(v.read("Index.md").content).toBe("[[Bio/a]]\n")
    expect(v.cards()).toHaveLength(1)
  })

  it.skipIf(process.platform === "win32")("does not take a note with a backslash in its name for another", async () => {
    const dir = vaultWith({ "Bio/Cell.md": CARD, "Bio\\Cell.md": "- a >> b\n" })
    const v = await open(dir)
    const { key } = v.cards().find((c) => c.path !== "Bio/Cell.md")!
    expect((await v.grade(key, 3)).reps).toBe(1)
    await v.append("Bio\\Cell.md", "- c >> d")
    expect(v.read("Bio\\Cell.md").content).toMatch(/^- a >> b \^g-\w{6}\n- c >> d\n$/)
    expect(await v.trash("Bio\\Cell.md")).toEqual({ path: ".trash/Bio\\Cell.md" })
    // A path from Windows still means the folder.
    expect(v.read("Bio\\Cell.md").content).toBe(CARD)
    expect(await v.create("Bio\\Core", "")).toMatchObject({ path: "Bio/Core.md" })
    expect([...snapshot(dir).keys()].sort()).toEqual(["Bio/Cell.md", "Bio/Core.md"])
  })

  it.skipIf(process.platform === "win32")("keeps a backslash in the name of a file that is imported or moves with its folder", async () => {
    const dir = vaultWith({ "Bio\\Cell.md": "a", "Bio/x\\y.md": "[[Bio/z]]\n", "Bio/z.md": "" })
    const v = await open(dir)
    const plan = { ...emptyPlan(), files: [{ path: "Bio\\Cell.md", content: "new" }] }
    const target = "Bio\\Cell (imported).md"
    expect(resolvePlan(v, plan)).toMatchObject([{ action: "rename", target }])
    expect((await applyPlan(v, plan)).renamed).toEqual([{ from: "Bio\\Cell.md", to: target }])
    expect((await applyPlan(v, plan)).skipped).toEqual(["Bio\\Cell.md"])
    expect(await v.renameFolder("Bio", "Chem")).toEqual({ moved: ["Chem/x\\y.md", "Chem/z.md"] })
    const paths = [target, "Bio\\Cell.md", "Chem/x\\y.md", "Chem/z.md"]
    expect([...snapshot(dir).keys()].sort()).toEqual(paths)
    expect(v.files().map((f) => f.path)).toEqual(paths)
    expect(v.read("Chem/x\\y.md").content).toBe("[[z]]\n")
  })

  it.skipIf(process.platform === "win32")("keeps notes in a folder with a backslash in its name", async () => {
    const dir = vaultWith({ "Bio\\Sub/a.md": CARD })
    const v = await open(dir)
    await v.rename("Bio\\Sub/a.md", "Bio\\Sub/b.md")
    await v.create("Bio\\Sub/New/c", "")
    expect([...snapshot(dir).keys()].sort()).toEqual(["Bio\\Sub/New/c.md", "Bio\\Sub/b.md"])
  })

  it("writes to no file behind a link, but still reads it", async () => {
    const [dir, outside] = [vaultWith({}), vaultWith({ "b.md": CARD })]
    for (const folder of ["Linked", "Daily", "Attachments"]) symlinkSync(outside, join(dir, folder))
    symlinkSync(join(outside, "b.md"), join(dir, "file.md"))
    symlinkSync(join(outside, "new.md"), join(dir, "gone.md"))
    const before = snapshot(outside)
    const v = await open(dir)
    const writes = {
      write: () => v.write("Linked/b.md", ""),
      create: () => v.create("Linked/new/c", ""),
      append: () => v.append("Linked/b.md", "- more"),
      dailyNote: () => dailyNote(v),
      saveAttachment: () => saveAttachment(v, "a.png", new Uint8Array()),
    }
    for (const [name, write] of Object.entries(writes)) await expect(write(), name).rejects.toThrow("Invalid path")
    await expect(v.append("file.md", "- more")).rejects.toThrow("Invalid path")
    await expect(v.append("gone.md", "- more")).rejects.toThrow("ENOENT")
    expect(snapshot(outside)).toEqual(before)
    expect(readlinkSync(join(dir, "file.md"))).toBe(join(outside, "b.md"))
    expect(v.read("Linked/b.md").content).toBe(CARD)
  })

  it("takes no file away from behind a link", async () => {
    const [dir, outside] = [vaultWith({}), vaultWith({ "b.md": CARD })]
    symlinkSync(outside, join(dir, "Linked"))
    const v = await open(dir)
    await expect(v.rename("Linked/b.md", "b.md")).rejects.toThrow("Invalid path")
    await expect(v.trash("Linked/b.md")).rejects.toThrow("Invalid path")
    expect(readdirSync(outside)).toEqual(["b.md"])
  })

  it("does not use a link in the trash as a folder", async () => {
    const [dir, outside] = [vaultWith({ "Bio/a.md": CARD, ".trash/old.md": "" }), join(vaultWith({}), "Bio")]
    mkdirSync(outside)
    // Obsidian moves a link that is deleted there as it is.
    symlinkSync(outside, join(dir, ".trash/Bio"))
    expect(await (await open(dir)).trash("Bio/a.md")).toEqual({ path: ".trash/Bio 2/a.md" })
    expect(readdirSync(outside)).toEqual([])
  })

  it("refuses a name with a zero byte before anything is written", async () => {
    const dir = vaultWith({ "a.md": CARD })
    const v = await open(dir)
    await expect(v.write("New/b\0.md", "")).rejects.toThrow("Invalid path")
    const files = ["c.md", "b\0.md"].map((path) => ({ path, content: "" }))
    await expect(applyPlan(v, { ...emptyPlan(), files })).rejects.toThrow("Invalid path")
    expect(readdirSync(dir)).toEqual([".fermate", "a.md"])
  })

  it("never gives a card the id of another note", async () => {
    const v = await open(vaultWith({ "a.md": CARD, "b.md": "- Ribosome >> RNA\n- Membrane\n" }))
    const random = vi.spyOn(crypto, "getRandomValues")
    const taken = <T>(bytes: T) => (bytes as Uint8Array).fill(10) as T
    random.mockImplementationOnce(taken)
    const card = v.cards().find((c) => c.path === "b.md")!
    const ids = await v.ensureIds("b.md", [card.tempId])
    random.mockImplementationOnce(taken)
    ids.set("line", await v.ensureBlockAt("b.md", 1))
    random.mockRestore()
    expect([...ids.values()]).toHaveLength(2)
    expect([...ids.values()]).not.toContain("g-aaaaaa")
  })

  it("changes a note with the longest name a file can have", async () => {
    const path = `${"x".repeat(252)}.md`
    const v = await open(vaultWith({ [path]: "a\n" }))
    await v.append(path, "b")
    expect(v.read(path).content).toBe("a\nb\n")
  })

  it("keeps both notes and the links to them when they are renamed to the same name at once", async () => {
    const v = await open(vaultWith({ "a.md": "a", "b.md": "b", "links.md": "[[a]], [[b]]\n" }))
    const results = await Promise.allSettled([v.rename("a.md", "c.md"), v.rename("b.md", "c.md")])
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"])
    expect(["b.md", "c.md", "links.md"].map((path) => v.read(path).content)).toEqual(["b", "a", "[[c]], [[b]]\n"])
  })

  it("finishes a rename that was killed before any of its writes when it is repeated", async () => {
    const script = `import fs from "node:fs"
      import { syncBuiltinESMExports } from "node:module"
      const { Vault } = await import(${JSON.stringify(join(import.meta.dirname, "vault.ts"))})
      const v = await Vault.open(process.argv[1])
      let writes = Number(process.argv[2])
      const { renameSync } = fs
      fs.renameSync = (from, to) => {
        if (writes-- === 0) process.kill(process.pid, "SIGKILL")
        renameSync(from, to)
      }
      syncBuiltinESMExports()
      await v.rename("Cell.md", "Bio/Zelle.md")`
    // Three notes with links, one of them the note itself, and then the move. Until then `[[Zelle]]` leads to another note.
    for (const writes of [0, 1, 2, 3]) {
      const dir = vaultWith({ "Cell.md": `[[Cell#Core]]\n${CARD}`, "a.md": "[[Cell]]\n", "z.md": "![[Cell|that one]]\n", "zoo/a/Zelle.md": "" })
      const program = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, dir, String(writes)], { stdio: "inherit" })
      expect(await once(program, "exit")).toEqual([null, "SIGKILL"])
      const v = await open(dir)
      await v.rename("Cell.md", "Bio/Zelle.md")
      expect(v.files().map((f) => [f.path, v.read(f.path).content])).toEqual([
        ["Bio/Zelle.md", `[[Bio/Zelle#Core]]\n${CARD}`],
        ["a.md", "[[Bio/Zelle]]\n"],
        ["z.md", "![[Bio/Zelle|that one]]\n"],
        ["zoo/a/Zelle.md", ""],
      ])
    }
  }, 60_000)

  it("repeats the rename of a folder that was killed after it changed the links", async () => {
    const files = { "Cell.md": "x\n", "Bio/Cell.md": "y\n", "Bio/a.md": "[[Bio/Cell]]\n", "b.md": "[[Bio/Cell]] [[a]]\n" }
    const [dir, again] = [vaultWith(files), vaultWith(files)]
    await (await open(dir)).renameFolder("Bio", "Chem")
    const read = (path: string) => readFileSync(join(dir, path), "utf8")
    expect([read("Chem/a.md"), read("b.md")]).toEqual(["[[Chem/Cell]]\n", "[[Chem/Cell]] [[a]]\n"])
    writeFileSync(join(again, "Bio/a.md"), read("Chem/a.md"))
    writeFileSync(join(again, "b.md"), read("b.md"))
    await (await open(again)).renameFolder("Bio", "Chem")
    expect(snapshot(again)).toEqual(snapshot(dir))
  })

  it("keeps every link when two programs rename a note at once and a third one adds links to it", async () => {
    const dir = vaultWith({ "Cell.md": CARD, ...Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`${i}.md`, "[[Cell]]\n"])) })
    const run = async (work: string) => {
      const script = `import { existsSync } from "node:fs"
        import { Vault } from ${JSON.stringify(join(import.meta.dirname, "vault.ts"))}
        const v = await Vault.open(process.argv[1])
        const has = (path) => existsSync(v.abs(path))
        ${work}
        await v.close()`
      const program = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, dir], { stdio: ["ignore", "pipe", "inherit"] })
      const out = program.stdout.toArray()
      expect(await once(program, "exit")).toEqual([0, null])
      return Buffer.concat(await out).toString().trim()
    }
    const rename = (name: string) => run(`while (!has("new 9.md")) await new Promise((r) => setTimeout(r, 1))
      await v.rename("Cell.md", "${name}.md").then(() => console.log("${name}"), (e) => console.log(e.message))`)
    const link = `for (let i = 0; has("Cell.md"); i++) await v.edit("new " + i + ".md", () => has("Cell.md") ? "[[Cell]]\\n" : "")`
    const results = await Promise.all([rename("X"), rename("Y"), run(link)])
    const name = results[0].length === 1 ? results[0] : results[1]
    expect(results.toSorted()).toEqual(["", "Not found: Cell.md", name])

    const notes = snapshot(dir)
    expect(notes.get(`${name}.md`)?.toString()).toBe(CARD)
    notes.delete(`${name}.md`)
    expect(notes.size).toBeGreaterThanOrEqual(110)
    expect([...notes].filter(([, content]) => content.toString() !== `[[${name}]]\n`)).toEqual([])
    expect((await open(dir)).backlinks(`${name}.md`)).toHaveLength(notes.size)
  }, 60_000)

  it("leaves no second copy of a file that cannot be deleted", async () => {
    const dir = vaultWith({ "Locked/Cell.md": CARD, "links.md": "[[Cell]]\n" })
    const v = await open(dir)
    const before = snapshot(dir)
    chmodSync(join(dir, "Locked"), 0o500)
    const results = await Promise.allSettled([v.rename("Locked/Cell.md", "Zelle.md"), v.trash("Locked/Cell.md")])
    chmodSync(join(dir, "Locked"), 0o700)
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"])
    expect(snapshot(dir)).toEqual(before)
    expect(readdirSync(join(dir, ".trash/Locked"))).toEqual([])
  })

  it("waits for another program that writes to the index, also while it reads a large vault", async () => {
    const dir = vaultWith({ "Bio.md": "- Nucleus >> DNA\n" })
    const v = await open(dir)
    const script = `
      const index = new (require("node:sqlite").DatabaseSync)(process.argv[1])
      index.exec("BEGIN IMMEDIATE; UPDATE files SET title = 'Bio'")
      console.log("locked")
      setTimeout(() => index.exec("COMMIT"), 5500)`
    const other = spawn(process.execPath, ["-e", script, join(dir, ".fermate/index.db")], { stdio: ["ignore", "pipe", "inherit"] })
    const exit = once(other, "exit")
    await once(other.stdout, "data")
    const graded = await v.grade(v.cards()[0].key, 3)
    expect(v.state(graded.key)?.history).toHaveLength(1)
    expect(await exit).toEqual([0, null])
  }, 30_000)

  it("goes on while another program writes, and then writes in order", async () => {
    const dir = vaultWith({ "Bio.md": "old\n", "Gone.md": "gone\n" })
    const v = await open(dir)
    for (const name of ["turn.db", "lock.db"]) {
      const other = new DatabaseSync(join(dir, ".fermate", name))
      other.exec("BEGIN IMMEDIATE")
      const writes = [v.append("Bio.md", name), v.append("Bio.md", "more"), v.trash("Gone.md")]
      const results = Promise.allSettled(writes)
      await new Promise((r) => setTimeout(r, 100))
      expect(v.read("Bio.md").content).not.toContain(name)
      rmSync(join(dir, "Gone.md"), { force: true })
      other.exec("ROLLBACK")
      other.close()
      const [, , trashed] = await results
      expect(v.read("Bio.md").content.endsWith(`${name}\nmore\n`)).toBe(true)
      expect(trashed).toMatchObject({ status: "rejected", reason: { message: "Not found: Gone.md" } })
      writeFileSync(join(dir, "Gone.md"), "gone\n")
    }
  })

  it("finishes what it was told to do before it closes", async () => {
    // More files than are written in one go.
    const files = Array.from({ length: 150 }, (_, i) => ({ path: `${i}.md`, content: "" }))
    const reviews = [{ id: "a", key: KEY, rating: 3 as const, ts: "2026-10-01T08:00:00Z" }]
    for (const [work, notes] of [
      [(v: Vault) => v.grade(v.cards()[0].key, 3), 1],
      [(v: Vault) => applyPlan(v, { files, reviews, warnings: [] }), 151],
    ] as const) {
      const dir = vaultWith({ "Bio.md": "- Nucleus >> DNA\n" })
      const v = await Vault.open(dir)
      const lock = new DatabaseSync(join(dir, ".fermate/lock.db"))
      lock.exec("BEGIN IMMEDIATE")
      const done = Promise.allSettled([work(v), v.close()])
      lock.close()
      expect((await done).filter((r) => r.status === "rejected")).toEqual([])
      expect(snapshot(dir).size).toBe(notes)
      expect(readFileSync(join(dir, ".fermate/reviews.jsonl"), "utf8").trim().split("\n")).toHaveLength(1)
    }
  })

  it("looks for its place once it can write, as other programs may take or move it until then", async () => {
    const dir = vaultWith({ "Cell.md": CARD, "a.md": "The cell\n" })
    const v = await open(dir)
    const [lock, index] = ["lock.db", "index.db"].map((name) => new DatabaseSync(join(dir, ".fermate", name)))
    lock.exec("BEGIN IMMEDIATE")
    const day = new Date(2026, 9, 20)
    const save = (name: string) => saveAttachment(v, name, Buffer.from(name))
    const written = Promise.all([v.updateBlock("g-aaaaaa", "Changed"), save("a.png"), save("a.png"), dailyNote(v, day), dailyNote(v, day)])
    const linked = expect(linkMention(v, "a.md", 0, "Cell.md")).rejects.toThrow("Not found: Cell.md")
    renameSync(join(dir, "Cell.md"), join(dir, "Zelle.md"))
    for (const table of ["ids", "cards", "files"]) index.exec(`UPDATE ${table} SET path = 'Zelle.md' WHERE path = 'Cell.md'`)
    index.close()
    for (const path of ["Attachments/a.png", "Daily/2026-10-20.md"]) {
      mkdirSync(join(dir, path, ".."))
      writeFileSync(join(dir, path), "theirs")
    }
    lock.close()
    const [block, first, second] = await written
    await linked
    expect([block.path, first, second]).toEqual(["Zelle.md", "Attachments/a 2.png", "Attachments/a 3.png"])
    expect(v.read("Zelle.md").content).toBe("- Changed ^g-aaaaaa\n")
    for (const path of ["Attachments/a.png", "Daily/2026-10-20.md"]) expect(v.read(path).content).toBe("theirs")
  })

  it("opens with every other card and review while another program deletes files", async () => {
    const cards = Array.from({ length: 50 }, (_, i) => [`${i}.md`, `- question ${i} >> answer\n`])
    const dir = vaultWith({ ...Object.fromEntries(cards), "z/Cell.md": CARD, ".fermate/reviews.jsonl": reviewLine("a", "2026-10-01") })
    const script = `
      const { mkdirSync, rmSync, writeFileSync } = require("node:fs")
      process.chdir(process.argv[1])
      for (let round = 0; ; round++) {
        for (let i = 0; i < 10; i++) {
          mkdirSync("gone/" + i, { recursive: true })
          for (let j = 0; j < 5; j++) writeFileSync("gone/" + i + "/" + j + ".md", "- gone >> gone")
          writeFileSync(".fermate/reviews (" + i + ").jsonl", "")
        }
        for (let i = 0; i < 10; i++) {
          rmSync("gone/" + i, { recursive: true })
          rmSync(".fermate/reviews (" + i + ").jsonl")
        }
        if (round === 0) console.log("running")
      }`
    const other = spawn(process.execPath, ["-e", script, dir], { stdio: ["ignore", "pipe", "inherit"] })
    const exit = once(other, "exit")
    try {
      await once(other.stdout, "data")
      for (let i = 0; i < 300; i++) {
        const v = await Vault.open(dir)
        const paths = v.cards().map((c) => c.path)
        const reviews = v.state(KEY)?.history.length
        await v.close()
        expect(paths.filter((path) => !path.startsWith("gone/"))).toHaveLength(51)
        expect(reviews).toBe(1)
      }
    } finally {
      other.kill()
      await exit
    }
  }, 60_000)

  it("has the cards that another program adds and lost those that it deletes while a vault opens", async () => {
    const notes = Array.from({ length: 1000 }, (_, i) => [`${i}.md`, `- question ${i} >> answer\n`])
    const dir = vaultWith(Object.fromEntries(notes))
    const script = `
      const { rmSync, writeFileSync } = require("node:fs")
      process.chdir(process.argv[1])
      for (let i = 0; ; i++) {
        writeFileSync("new " + i + ".md", "- new >> card")
        rmSync(i + ".md", { force: true })
        if (i === 0) console.log("running")
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2)
      }`
    const other = spawn(process.execPath, ["-e", script, dir], { stdio: ["ignore", "pipe", "inherit"] })
    const exit = once(other, "exit")
    await once(other.stdout, "data")
    const v = await open(dir, true)
    other.kill()
    await exit
    // The last one is empty if the program was killed before it wrote the text.
    const onDisk = readdirSync(dir).filter((name) => name.endsWith(".md") && statSync(join(dir, name)).size > 0).sort()
    await waitFor(() => JSON.stringify(v.cards().map((c) => c.path).sort()) === JSON.stringify(onDisk))
  })

  it("has the cards that another program adds while this one is too busy to look", async () => {
    const dir = vaultWith(Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`${i}.md`, `- question ${i} >> answer\n`])))
    const script = `
      const { writeFileSync } = require("node:fs")
      process.chdir(process.argv[1])
      for (let i = 0; i < 1000; i++) {
        writeFileSync("new " + i + ".md", "- new >> card")
        if (i === 0) console.log("running")
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2)
      }`
    const v = await open(dir, true)
    const other = spawn(process.execPath, ["-e", script, dir], { stdio: ["ignore", "pipe", "inherit"] })
    const exit = once(other, "exit")
    await once(other.stdout, "data")
    while (other.exitCode === null) {
      await new Promise((res) => setTimeout(res, 20))
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100)
    }
    await exit
    await waitFor(() => v.cards().length === 2000, 15_000)
  }, 30_000)

  it("has the card of a note that is added right before its new folder is watched", async () => {
    const dir = vaultWith({ "Cell.md": CARD })
    const v = await open(dir, true)
    const { watch } = fs
    const spy = vi.spyOn(fs, "watch").mockImplementation(((path: string, ...rest: []) => {
      if (path.endsWith("/Bio")) writeFileSync(join(path, "late.md"), "- late >> card")
      return watch(path, ...rest)
    }) as typeof watch)
    syncBuiltinESMExports()
    try {
      mkdirSync(join(dir, "Bio"))
      await waitFor(() => v.cards().length === 2)
    } finally {
      spy.mockRestore()
      syncBuiltinESMExports()
    }
  })

  it("has the cards of a folder that could not be listed before", async () => {
    const dir = vaultWith({ "Bio.md": CARD })
    const v = await open(dir, true)
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const list = vi.spyOn(fs.promises, "readdir").mockRejectedValue(Object.assign(new Error("too many open files"), { code: "EMFILE" }))
    syncBuiltinESMExports()
    try {
      writeFileSync(join(dir, "a.md"), "- a >> a\n")
      await waitFor(() => log.mock.calls.length > 0)
    } finally {
      list.mockRestore()
      syncBuiltinESMExports()
      log.mockRestore()
    }
    writeFileSync(join(dir, "b.md"), "- b >> b\n")
    await waitFor(() => v.cards().length === 3)
  })

  it("watches nothing after it failed to open, or the program would never end", async () => {
    const dir = vaultWith({ "Bio.md": CARD, ".fermate/reviews.jsonl/folder": "" })
    await expect(open(dir, true)).rejects.toThrow("EISDIR")
    await waitFor(() => !process.getActiveResourcesInfo().includes("FSEventWrap"))
  })

  it("keeps what several programs write to the same note at once", async () => {
    const cards = Array.from({ length: 100 }, (_, i) => `- question ${i} >> answer`)
    const dir = vaultWith({ "Bio.md": `${cards.join("\n")}\n` })
    const run = async (work: string) => {
      const script = `import { Vault } from ${JSON.stringify(join(import.meta.dirname, "vault.ts"))}
        const v = await Vault.open(process.argv[1])
        ${work}
        await v.close()`
      const [code] = await once(spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, dir], { stdio: "inherit" }), "exit")
      return code as number
    }
    const append = (name: string) => run(`for (let i = 0; i < 1000; i++) await v.append("Bio.md", "- ${name} " + i)`)
    const codes = await Promise.all([append("a"), append("b"), run("for (const card of v.cards()) await v.grade(card.key, 3)")])
    expect(codes).toEqual([0, 0, 0])

    const v = await open(dir)
    const lines = v.read("Bio.md").content.trimEnd().split("\n")
    expect(lines.slice(0, 100).map((line) => line.replace(/ \^g-\w{6}$/, ""))).toEqual(cards)
    for (const name of ["a", "b"]) expect(lines.filter((line) => line.startsWith(`- ${name} `))).toEqual(Array.from({ length: 1000 }, (_, i) => `- ${name} ${i}`))
    expect(lines).toHaveLength(2100)
    expect(v.cards().map((card) => v.state(card.key)?.history.length)).toEqual(cards.map(() => 1))
  }, 300_000)

  it("updates an old index in place, as another program may have it open", async () => {
    const dir = vaultWith({ "Bio.md": CARD, ".fermate/index.db": "" })
    const other = new DatabaseSync(join(dir, ".fermate/index.db"))
    other.exec("PRAGMA journal_mode = WAL; CREATE TABLE cards (old TEXT); PRAGMA user_version = 13")
    await open(dir)
    expect(other.prepare("SELECT key FROM cards").all()).toEqual([{ key: KEY }])
    other.close()
  })

  it("opens with all cards and takes edits whatever part of the index is damaged", async () => {
    const notes = Array.from({ length: 40 }, (_, i) => [`${i}.md`, `- question ${i} >> answer [[${i + 1}]]\n`])
    const dir = vaultWith({ ...Object.fromEntries(notes), "log.md": "" })
    await (await Vault.open(dir)).close()
    const index = join(dir, ".fermate/index.db")
    const pagesOf = (file: Buffer) => Array.from({ length: file.length / 4096 }, (_, i) => file.subarray(i * 4096, (i + 1) * 4096))
    const older = pagesOf(readFileSync(index))
    const changed = await Vault.open(dir)
    await changed.append("10.md", "- more")
    await changed.close()
    const intact = readFileSync(index)
    const pages = pagesOf(intact)
    expect(pages.length).toBeGreaterThan(15)
    const garbled = pages.map((_, i) => Buffer.concat(pages.with(i, Buffer.alloc(4096, 0xaa))))
    // Every page is valid here, but one is in the wrong place.
    const mixed = pages.flatMap((_, i) => pages.filter((page) => page !== pages[i]).map((page) => Buffer.concat(pages.with(i, page))))
    // A sync that copies the index while it is written gets some pages from before.
    const stale = older.flatMap((page, i) => (page.equals(pages[i]) ? [] : [Buffer.concat(pages.with(i, page))]))
    const text = Buffer.from(intact.toString("latin1").replaceAll('"tempId"', "\0".repeat(8)), "latin1")
    for (const [i, damaged] of [...garbled, ...mixed, ...stale, text, intact.subarray(0, intact.length / 2)].entries()) {
      rmSync(index)
      writeFileSync(index, damaged)
      appendFileSync(join(dir, "log.md"), "- changed\n")
      utimesSync(join(dir, "log.md"), 1_700_000_000, 1_700_000_000)
      const v = await Vault.open(dir)
      expect(v.cards().map((c) => c.path).sort(), `damage ${i}`).toEqual(notes.map(([path]) => path).sort())
      if (![...mixed, ...stale].includes(damaged)) expect(v.search("question", 100)).toHaveLength(40)
      await v.append("log.md", "- read")
      await v.close()
    }
  }, 60_000)

  it("does not parse notes again that only have another time, as in an index from another device", async () => {
    const dir = vaultWith({ "Bio.md": CARD, "Cell.md": "" })
    await (await Vault.open(dir)).close()
    const index = new DatabaseSync(join(dir, ".fermate/index.db"))
    const files = () => index.prepare("SELECT id, path, mtime FROM files ORDER BY path").all()
    // Some syncs only keep whole seconds.
    utimesSync(join(dir, "Bio.md"), 1_700_000_000, 1_700_000_000)
    const v = await open(dir)
    expect(files()).toMatchObject([{ id: 1, path: "Bio.md", mtime: 1_700_000_000_000 }, { id: 2 }])
    index.close()
    writeFileSync(join(dir, "Bio.md"), CARD.replace("DNA", "RNA"))
    utimesSync(join(dir, "Bio.md"), 1_700_000_001, 1_700_000_001)
    await v.sync()
    expect(v.cards().map((c) => c.back)).toEqual(["RNA"])
  })

  it("searches, reads changes and reports an edit as saved after damage that only shows in use", async () => {
    const dir = vaultWith({ "Bio.md": "- Nucleus >> DNA of a heart\n", "Cell.md": "- Cell >> small\n" })
    const damage = () => {
      const index = new DatabaseSync(join(dir, ".fermate/index.db"), { defensive: false })
      index.exec("UPDATE fts_data SET block = x'ffffffffffffffff' WHERE id >= 10")
      index.close()
    }
    const [v, other] = [await open(dir), await open(dir)]
    damage()
    expect(v.search("nucleus").map((hit) => hit.path)).toEqual(["Bio.md"])
    expect(other.search("nucleus").map((hit) => hit.path)).toEqual(["Bio.md"])
    damage()
    const events: string[] = []
    v.on("event", (e) => events.push(e.path))
    await v.append("Cell.md", "- Nucleus >> centre")
    expect(v.read("Cell.md").content).toBe("- Cell >> small\n- Nucleus >> centre\n")
    expect(events).toEqual(["Cell.md"])
    expect(v.search("nucleus")).toHaveLength(2)
    // The new index has a change of another program already, which is still to be reported.
    damage()
    writeFileSync(join(dir, "Cell.md"), "- Nucleus >> core\n")
    await v.edit("Cell.md", (source) => source)
    expect(events).toEqual(["Cell.md", "Cell.md"])
    damage()
    writeFileSync(join(dir, "Heart.md"), "- Nucleus >> none\n")
    await v.sync()
    expect(v.search("nucleus")).toHaveLength(3)
    expect(other.search("nucleus")).toHaveLength(3)
    damage()
    expect(unlinked(other, "Heart.md")).toHaveLength(1)
    // The new index is kept, not made again for each search.
    rmSync(join(dir, ".fermate/index.db"))
    expect(other.search("nucleus")).toHaveLength(3)
    expect(existsSync(join(dir, ".fermate/index.db"))).toBe(false)
  })

  // A copy may write into the file that is there instead of replacing it.
  it("saves edits after an index was overwritten, with and without a search before", async () => {
    for (const damage of [(index: Buffer) => index.subarray(0, index.length / 2), (index: Buffer) => index.fill(0xa5)]) {
      for (const isSearched of [false, true]) {
        const dir = vaultWith({ "Bio.md": "- Nucleus >> DNA\n" })
        const [v, other] = [await open(dir), await open(dir)]
        const events: string[] = []
        v.on("event", (e) => events.push(e.path))
        const index = join(dir, ".fermate/index.db")
        writeFileSync(index, damage(readFileSync(index)))
        if (isSearched) {
          expect(v.search("nucleus")).toHaveLength(1)
          expect(v.files()).toHaveLength(1)
        }
        await v.append("Bio.md", "- Nucleus >> centre")
        await other.append("Bio.md", "- Nucleus >> core")
        await v.append("Bio.md", "- Nucleus >> last")
        expect(v.read("Bio.md").content).toBe("- Nucleus >> DNA\n- Nucleus >> centre\n- Nucleus >> core\n- Nucleus >> last\n")
        expect(events).toEqual(["Bio.md", "Bio.md"])
        for (const vault of [v, other]) expect(vault.search("nucleus")).toHaveLength(4)
      }
    }
  })

  it("reports an edit as saved although the index cannot be read after it", async () => {
    const dir = vaultWith({ "Bio/course.md": "---\ntitle: Bio\n---\n", "Bio/a.md": CARD })
    const v = await open(dir)
    await v.grade(KEY, 3)
    for (const [damage, title] of [["ALTER TABLE files RENAME fm TO damaged", "Cells"], ["ALTER TABLE cards RENAME data TO damaged", "Biology"]]) {
      const index = new DatabaseSync(join(dir, ".fermate/index.db"))
      index.exec(damage)
      index.close()
      await v.write("Bio/course.md", `---\ntitle: ${title}\n---\n`)
      expect(v.courses.map((c) => c.title)).toEqual([title])
      expect(v.state(KEY)?.card.reps).toBe(1)
    }
  })

  it("counts no review twice and loses none because of a damaged index", async () => {
    const dir = vaultWith({ "Bio.md": CARD, "Cell.md": "" })
    const [v, index] = [await open(dir), join(dir, ".fermate/index.db")]
    const reps = (vault: Vault) => vault.state(KEY)?.card.reps
    const damage = async () => {
      // After an edit, the cards are read again.
      await v.append("Cell.md", "- a >> b")
      writeFileSync(index, "damaged".repeat(1000))
    }
    for (let i = 0; i < 3; i++) await v.grade(KEY, 3)
    await damage()
    // Now the index cannot be made again either.
    rmSync(index)
    mkdirSync(index)
    await expect(v.undo()).rejects.toThrow()
    rmSync(index, { recursive: true })
    expect(await v.undo()).toEqual({ key: KEY })
    expect(reps(v)).toBe(2)

    await damage()
    expect(await v.undo()).toEqual({ key: KEY })
    expect(reps(v)).toBe(1)

    await damage()
    await (await open(dir)).grade(KEY, 3)
    writeFileSync(index, "damaged".repeat(1000))
    expect(v.loadReviews()).toBe(true)
    expect(reps(v)).toBe(2)
    expect(reps(await open(dir))).toBe(2)
  })

  it("can repeat a rename that a damaged index stopped", async () => {
    const dir = vaultWith({ "Bio.md": CARD, "Cell.md": "See [[Bio]].\n" })
    const v = await open(dir)
    const index = new DatabaseSync(join(dir, ".fermate/index.db"))
    index.exec("DROP TABLE links")
    index.close()
    await expect(async () => v.rename("Bio.md", "Biology.md")).rejects.toThrow("no such table")
    expect(v.read("Cell.md").content).toBe("See [[Bio]].\n")
    await v.rename("Bio.md", "Biology.md")
    expect(v.read("Cell.md").content).toBe("See [[Biology]].\n")
  })

  it("opens when a file of the write lock is damaged", async () => {
    const dir = vaultWith({ "Bio.md": CARD })
    for (const name of ["turn.db", "lock.db"]) {
      await (await Vault.open(dir)).close()
      writeFileSync(join(dir, ".fermate", name), "damaged".repeat(1000))
      const v = await open(dir)
      await v.append("Bio.md", `- ${name} >> kept`)
    }
    expect((await open(dir)).cards()).toHaveLength(3)
  })

  it("makes an index again whose tables are from different times", async () => {
    const dir = vaultWith({ "Bio.md": "- Nucleus >> DNA\n\nSee [[Cell]].\n", "Cell.md": "- Cell >> small\n" })
    for (const sql of ["DELETE FROM files WHERE path = 'Bio.md'", "DELETE FROM fts WHERE rowid >> 32 = (SELECT id FROM files WHERE path = 'Bio.md')"]) {
      await (await Vault.open(dir)).close()
      const index = new DatabaseSync(join(dir, ".fermate/index.db"))
      expect(index.prepare(sql).run().changes).toBeGreaterThan(0)
      index.close()
      const v = await open(dir)
      expect(v.cards().map((c) => c.path)).toEqual(["Bio.md", "Cell.md"])
      expect(v.search("nucleus")).toHaveLength(1)
      expect(v.backlinks("Cell.md")).toHaveLength(1)
    }
  })

  it("keeps an index whose note has nothing to search in", async () => {
    const dir = vaultWith({ "Empty.md": "- \u00a0\n" })
    await (await Vault.open(dir)).close()
    const index = new DatabaseSync(join(dir, ".fermate/index.db"))
    index.exec("UPDATE files SET title = 'kept'")
    index.close()
    expect((await open(dir)).files()).toMatchObject([{ title: "kept" }])
  })

  it("makes a damaged index again and leaves the one of another user", async () => {
    const dir = vaultWith({ "Bio.md": CARD })
    await open(dir)
    const ofAnother = () => readFileSync(join(dir, ".fermate/index.db"))
    const before = ofAnother()
    const uid = process.geteuid!() + 1
    const user = vi.spyOn(process, "geteuid").mockReturnValue(uid)
    try {
      const v = await open(dir)
      const damage = () => writeFileSync(join(dir, `.fermate/index-${uid}.db`), "damaged".repeat(1000), { flag: "r+" })
      damage()
      expect(v.search("nucleus")).toHaveLength(1)
      damage()
      await v.append("Bio.md", "- Nucleus >> centre")
      damage()
      expect((await open(dir)).search("nucleus")).toHaveLength(2)
      expect(ofAnother().equals(before)).toBe(true)
    } finally {
      user.mockRestore()
    }
  })

  it.each([
    ["symbolic", symlinkSync],
    ["hard", linkSync],
  ])("leaves a note as it is when a file of the write lock is a %s link to it", async (_, link) => {
    for (const name of ["turn.db", "lock.db"]) {
      const dir = vaultWith({ "Bio.md": CARD })
      await (await Vault.open(dir)).close()
      rmSync(join(dir, ".fermate", name))
      link(join(dir, "Bio.md"), join(dir, ".fermate", name))
      await expect(Vault.open(dir)).rejects.toThrow("file is not a database")
      expect(readFileSync(join(dir, "Bio.md"), "utf8")).toBe(CARD)
    }
  })

  // Root may change every file.
  it.skipIf(process.getuid?.() === 0)("does not open without the right to change the write lock, as programs would not wait for each other", async () => {
    const dir = vaultWith({ "Bio.md": CARD })
    const other = await open(dir)
    for (const name of ["turn.db", "lock.db"]) {
      chmodSync(join(dir, ".fermate", name), 0o444)
      await expect(Vault.open(dir)).rejects.toThrow(`permission denied, access '${join(dir, ".fermate", name)}'`)
      chmodSync(join(dir, ".fermate", name), 0o600)
    }
    await other.append("Bio.md", "- still >> works")
  })

  it("opens when a sync puts a damaged index in the place of the one that a running program uses", async () => {
    const dir = vaultWith({ "Bio.md": CARD })
    await (await Vault.open(dir)).close()
    const script = `import { Vault } from ${JSON.stringify(join(import.meta.dirname, "vault.ts"))}
      const v = await Vault.open(process.argv[1])
      await v.append("Bio.md", "- a >> b")
      console.log("running")
      while (!v.read("Bio.md").content.includes("- c >> d")) await new Promise((r) => setTimeout(r, 1))
      await v.append("Bio.md", "- e >> f")
      await v.close()`
    const program = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, dir], { stdio: ["ignore", "pipe", "inherit"] })
    const exit = once(program, "exit")
    await once(program.stdout, "data")
    writeFileSync(join(dir, ".fermate/synced"), "damaged")
    renameSync(join(dir, ".fermate/synced"), join(dir, ".fermate/index.db"))
    const v = await open(dir)
    expect(v.cards()).toHaveLength(2)
    await v.append("Bio.md", "- c >> d")
    expect(await exit).toEqual([0, null])
    expect((await open(dir)).cards()).toHaveLength(4)
  })

  it("keeps what two programs append while a sync replaces the index with an older one", async () => {
    const dir = vaultWith({ "Bio.md": CARD })
    await (await Vault.open(dir)).close()
    const place = (name: string) => join(dir, ".fermate", name)
    cpSync(place("index.db"), place("older"))
    const script = `import { Vault } from ${JSON.stringify(join(import.meta.dirname, "vault.ts"))}
      const v = await Vault.open(process.argv[1])
      for (let i = 0; i < 200; i++) await v.append("Bio.md", "- " + process.argv[2] + " " + i)
      await v.close()`
    const append = (name: string) => once(spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, dir, name], { stdio: "inherit" }), "exit")
    const replace = () => {
      cpSync(place("older"), place("synced"))
      renameSync(place("synced"), place("index.db"))
    }
    const first = append("a")
    await waitFor(() => readFileSync(join(dir, "Bio.md"), "utf8") !== CARD)
    replace()
    let running = true
    const ends = Promise.all([first, append("b")]).finally(() => (running = false))
    let replaced = 1
    for (; running; replaced++) {
      await new Promise((r) => setTimeout(r, replaced % 20))
      replace()
    }
    expect(await ends).toEqual([[0, null], [0, null]])
    expect(replaced).toBeGreaterThan(10)
    const lines = readFileSync(join(dir, "Bio.md"), "utf8").trimEnd().split("\n")
    for (const name of ["a", "b"]) expect(lines.filter((line) => line.startsWith(`- ${name} `))).toEqual(Array.from({ length: 200 }, (_, i) => `- ${name} ${i}`))
    expect(lines).toHaveLength(401)
  }, 60_000)

  it("keeps an edit during which a sync replaces the index and another program reads the new one", async () => {
    const dir = vaultWith({ "Bio.md": CARD })
    const v = await open(dir)
    const place = (name: string) => join(dir, ".fermate", name)
    cpSync(place("index.db"), place("synced"))
    let runs = 0
    await v.edit("Bio.md", (source) => {
      runs++
      expect(existsSync(place("index.db-journal"))).toBe(true)
      renameSync(place("synced"), place("index.db"))
      // SQLite takes the journal for one that a crash has left behind in the new index, and deletes it.
      const reader = new DatabaseSync(place("index.db"))
      reader.prepare("SELECT path FROM files").all()
      reader.close()
      expect(existsSync(place("index.db-journal"))).toBe(false)
      return `${source}- a >> b\n`
    })
    expect(runs).toBe(1)
    await v.append("Bio.md", "- c >> d")
    expect(v.read("Bio.md").content).toBe(`${CARD}- a >> b\n- c >> d\n`)
    await expectAsOnDisk(v, dir)
  })

  it("knows and reports what another program changed after a sync replaced the index", async () => {
    const dir = vaultWith({ "Cell.md": CARD, "links.md": "", "Secret.md": "" })
    const v = await open(dir, true)
    const other = await open(dir)
    const place = (name: string) => join(dir, ".fermate", name)
    cpSync(place("index.db"), place("synced"))
    await v.append("Secret.md", "newer than the index")
    const events: string[] = []
    v.on("event", (e) => events.push(e.path))
    renameSync(place("synced"), place("index.db"))
    chmodSync(join(dir, "Secret.md"), 0)
    await expect(v.rename("Cell.md", "Zelle.md")).rejects.toThrow("EACCES")
    chmodSync(join(dir, "Secret.md"), 0o600)
    await other.append("links.md", "[[Cell]]")
    await v.rename("Cell.md", "Zelle.md")
    expect(v.read("links.md").content).toBe("[[Zelle]]\n")
    await other.append("Other.md", "- a >> b")
    renameSync(place("index.db"), place("synced"))
    await v.append("Mine.md", "- c >> d")
    await waitFor(() => events.includes("Other.md"))
    expect(v.cards().map((c) => c.path)).toEqual(["Mine.md", "Other.md", "Zelle.md"])
  })

  it("keeps the damaged index's replacement that another program made meanwhile", async () => {
    const dir = vaultWith({ "Bio.md": CARD })
    await (await Vault.open(dir)).close()
    const [index, rebuilt] = [join(dir, ".fermate/index.db"), join(dir, ".fermate/rebuilt")]
    cpSync(index, rebuilt)
    const other = new DatabaseSync(rebuilt)
    other.exec("UPDATE files SET title = 'Rebuilt'")
    other.close()
    writeFileSync(index, "damaged")
    const script = `
      process.chdir(process.argv[1])
      const turn = new (require("node:sqlite").DatabaseSync)("turn.db")
      turn.exec("BEGIN IMMEDIATE")
      console.log("locked")
      setTimeout(() => {
        require("node:fs").renameSync("rebuilt", "index.db")
        turn.exec("ROLLBACK")
      }, 500)`
    const program = spawn(process.execPath, ["-e", script, join(dir, ".fermate")], { stdio: ["ignore", "pipe", "inherit"] })
    const exit = once(program, "exit")
    await once(program.stdout, "data")
    const v = await open(dir)
    expect(await exit).toEqual([0, null])
    expect(v.files().map((f) => f.title)).toEqual(["Rebuilt"])
  })

  it("does not delete an index that another program keeps locked", async () => {
    const dir = vaultWith({ "Bio.md": CARD })
    await (await Vault.open(dir)).close()
    const index = join(dir, ".fermate/index.db")
    const other = new DatabaseSync(index)
    other.exec("PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE")
    const before = statSync(index).ino
    const exec = DatabaseSync.prototype.exec
    const impatient = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
      exec.call(this, sql.replace("busy_timeout = 60000", "busy_timeout = 100"))
    })
    await expect(open(dir)).rejects.toThrow("database is locked")
    impatient.mockRestore()
    expect(statSync(index).ino).toBe(before)
    other.close()
  })

  it("keeps the old note when the disk is full in the middle of a write", () => {
    const dir = vaultWith({ "a.md": "old" })
    const script = `import { atomicWrite } from ${JSON.stringify(join(import.meta.dirname, "fs.ts"))}
      try { atomicWrite(process.argv[1], "x".repeat(1e6)) } catch (e) { console.log(e.code) }`
    // The limit on the file size cuts a write short like a full disk does.
    const out = execFileSync("sh", ["-c", 'ulimit -f 20; exec "$@"', "sh", process.execPath, "--import", "tsx", "--input-type=module", "-e", script, join(dir, "a.md")])
    expect(out.toString().trim()).toBe("EFBIG")
    expect(readdirSync(dir)).toEqual(["a.md"])
    expect(readFileSync(join(dir, "a.md"), "utf8")).toBe("old")
  })

  it("keeps who may read and write a note when it is changed and moved", async () => {
    const dir = vaultWith({ "Cell.md": CARD, "links.md": "[[Cell]]\n", "new.md": "" })
    // Not all users are in a second group.
    const group = Number(execFileSync("id", ["-G"]).toString().trim().split(" ").at(-1))
    const modes = (...paths: string[]) => paths.map((path) => (statSync(join(dir, path)).mode & 0o777).toString(8))
    chmodSync(join(dir, "Cell.md"), 0o600)
    chownSync(join(dir, "links.md"), -1, group)
    chmodSync(join(dir, "links.md"), 0o664)
    const v = await open(dir)
    await v.create("other.md", "")
    expect(modes("other.md")).toEqual(modes("new.md"))

    await v.edit("Cell.md", (source) => `${source}more\n`)
    expect(modes("Cell.md")).toEqual(["600"])
    expect((await v.rename("Cell.md", "Bio/Zelle.md")).updated).toEqual(["links.md"])
    expect(modes("Bio/Zelle.md", "links.md")).toEqual(["600", "664"])
    expect(statSync(join(dir, "links.md")).gid).toBe(group)

    // Nobody can give a note to a group they are not in, and some file systems refuse all changes.
    const refuse = () => {
      throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" })
    }
    const spies = [vi.spyOn(fs, "fchownSync").mockImplementation(refuse)]
    syncBuiltinESMExports()
    try {
      await v.append("links.md", "more")
      expect(modes("links.md")).toEqual(["644"])
      chmodSync(join(dir, "links.md"), 0o660)
      await v.append("links.md", "more")
      expect(modes("links.md")).toEqual(["600"])

      spies.push(vi.spyOn(fs, "fchmodSync").mockImplementation(refuse))
      syncBuiltinESMExports()
      await v.edit("Bio/Zelle.md", () => CARD)
      await v.trash("Bio/Zelle.md")
      expect(spies.map((spy) => spy.mock.calls.length > 0)).toEqual([true, true])
    } finally {
      for (const spy of spies) spy.mockRestore()
      syncBuiltinESMExports()
    }
    expect(readFileSync(join(dir, ".trash/Bio/Zelle.md"), "utf8")).toBe(CARD)
    expect(modes(".trash/Bio/Zelle.md")).toEqual(["600"])
  })

  it("keeps what only the owner may read private in the index, the trash and new folders", async () => {
    const dir = vaultWith({ "Secret.md": CARD, "Private/Sub/a.md": "", "Private/Sub/b.md": "", "Private/Sub/c.md": "", "Hall/Room/a.md": "", "Bio/a.md": "", ".fermate/index.db": "", ".trash/Private/old.md": "" })
    const mode = (path: string) => (statSync(join(dir, path)).mode & 0o777).toString(8)
    const index = join(dir, ".fermate/index.db")
    chmodSync(join(dir, "Secret.md"), 0o600)
    for (const [path, mode] of [["Private", 0o700], ["Private/Sub", 0o755], ["Bio", 0o750], ["Hall", 0o711], ["Hall/Room", 0o750], [".trash/Private", 0o755], [".fermate/index.db", 0o644]] as const) chmodSync(join(dir, path), mode)
    const v = await open(dir)
    expect(mode(".fermate/index.db")).toBe("600")
    // A sync may give its copy other permissions.
    cpSync(index, `${index}.synced`)
    chmodSync(`${index}.synced`, 0o644)
    renameSync(`${index}.synced`, index)
    await v.append("Secret.md", "- a >> b")
    expect(mode(".fermate/index.db")).toBe("600")
    rmSync(index)
    await v.append("Secret.md", "- c >> d")
    expect(mode(".fermate/index.db")).toBe("600")

    // The old folder in the trash shows its names to everyone.
    expect(await v.trash("Private/Sub/a.md")).toEqual({ path: ".trash/Private 2/Sub/a.md" })
    expect(await v.trash("Private/Sub/b.md")).toEqual({ path: ".trash/Private 2/Sub/b.md" })
    expect(await v.trash("Bio/a.md")).toEqual({ path: ".trash/Bio/a.md" })
    expect([".trash/Private 2", ".trash/Private 2/Sub", ".trash/Bio"].map(mode)).toEqual(["700", "755", "750"])

    await v.renameFolder("Private/Sub", "New/Deep/Sub")
    await v.rename("New/Deep/Sub/c.md", "Newer/c.md")
    expect(["New", "New/Deep", "New/Deep/Sub", "Newer"].map(mode)).toEqual(["700", "700", "755", "700"])
    // Others can open what they know the name of in the outer folder, but not in the inner one.
    await v.rename("Hall/Room/a.md", "Newest/a.md")
    expect(mode("Newest")).toBe("710")
  })

  it("gives no other group what only the one of a folder may see", () => {
    // Only root can make folders for groups that it is not in.
    const folder = (gid: number, mode: number) => ({ uid: 1, gid, mode })
    expect(commonAccess([folder(1, 0o750), folder(2, 0o750)])!.mode).toBe(0o700)
    expect(commonAccess([folder(1, 0o755), folder(2, 0o750)])).toEqual(folder(2, 0o750))
    // Without the group the first file in the trash made it so, and the next ones have to find it.
    expect(isFolderLike(folder(2, 0o700), folder(1, 0o750))).toBe(true)
    expect(isFolderLike(folder(2, 0o750), folder(1, 0o750))).toBe(false)
  })

  it("opens for several users of whom each has notes that no other may read", async () => {
    const dir = vaultWith({ "Bio.md": CARD, "Shared/Secret.md": "- Secret >> Plan\n", "Group/a.md": "", "Group/Private/b.md": "- Hidden >> Card\n", "Listed/c.md": "- Listed >> Name\n", "Listed/Sub/d.md": "", "Later/e.md": "- Later >> Date\n" })
    const v = await open(dir)
    const secrets = [join(dir, "Shared/Secret.md"), join(dir, "Group/Private")]
    const uid = process.geteuid!()
    // The other user is this one under another number, who may no longer read the notes either.
    for (const path of secrets) chmodSync(path, 0)
    // Shows its names, but nothing about the files.
    chmodSync(join(dir, "Listed"), 0o400)
    const user = vi.spyOn(process, "geteuid").mockReturnValue(uid + 1)
    try {
      const other = await open(dir)
      expect(other.files().map((f) => f.path)).toEqual(["Bio.md", "Group/a.md", "Later/e.md"])
      expect(other.search("Secret")).toEqual([])
      const index = `.fermate/index-${uid + 1}.db`
      expect(statSync(join(dir, index)).mode & 0o777).toBe(0o600)
      await other.append("Bio.md", "- a >> b")
      await expect(other.create("Shared/Secret.md", "")).rejects.toThrow("EACCES")
      // They could have links that would have to change.
      await other.append("Shared/Bio.md", "[[Bio]]")
      for (const folder of ["Shared", "Group"]) await expect(other.renameFolder(folder, "New")).rejects.toThrow("EACCES")
      // A note or folder can also become private while the vault is open.
      for (const path of ["Bio.md", "Later"]) chmodSync(join(dir, path), 0)
      await other.changeFiles(() => ["Bio.md", "Later/e.md"])
      expect(other.cards()).toEqual([])
    } finally {
      user.mockRestore()
      for (const path of [...secrets, ...["Bio.md", "Later", "Listed"].map((path) => join(dir, path))]) chmodSync(path, 0o700)
    }
    await v.sync()
    expect(v.cards().map((c) => c.path)).toEqual(["Bio.md", "Bio.md", "Group/Private/b.md", "Later/e.md", "Listed/c.md", "Shared/Secret.md"])
  })

  it("changes only the lines of the given keys in the frontmatter", () => {
    const note = "---\r\nexam: 2026-10-19\r\ntags: a\n...\r\n# Bio\nCell\r\n"
    expect(setFrontmatter(note, { exam: "2026-10-20", exam_mode: true })).toBe(
      "---\r\nexam: 2026-10-20\r\ntags: a\nexam_mode: true\r\n...\r\n# Bio\nCell\r\n",
    )
  })

  it("ignores an exam on a day that does not exist", async () => {
    const dir = copyDemo()
    writeFileSync(join(dir, "Linear Algebra/course.md"), "---\nexam: 2026-11-31\n---\n")
    const v = await open(dir)
    expect(v.courses.find((c) => c.id === "Linear Algebra")).toMatchObject({ exam: undefined, examMode: false })
  })

  it("renames a note, rewrites links to it and trashes notes", async () => {
    const dir = copyDemo()
    const v = await open(dir)
    const r = await v.rename("Linear Algebra/03 Eigenvalues.md", "Linear Algebra/Eigen/Eigenvalues and Eigenvectors.md")
    expect(r.updated.sort()).toEqual(["Inbox.md", "Linear Algebra/course.md"])
    expect(readFileSync(join(dir, "Inbox.md"), "utf8")).toContain("[[Eigenvalues and Eigenvectors#Diagonalization]]")
    expect(readFileSync(join(dir, "Linear Algebra/course.md"), "utf8")).toContain("- [[Eigenvalues and Eigenvectors]]\n- [[04 Determinants]]")
    expect(v.cards().some((c) => c.path === "Linear Algebra/Eigen/Eigenvalues and Eigenvectors.md")).toBe(true)
    writeFileSync(join(dir, "Notes.md"), "See [[Lineare Algebra]].\n")
    await v.sync()
    expect(v.resolve("LA")).toBe("Linear Algebra/course.md")
    expect(v.backlinks("Linear Algebra/course.md").map((b) => b.path)).toContain("Notes.md")
    const moved = await v.renameFolder("Linear Algebra/Eigen", "Archive/Eigen")
    expect(moved.moved).toEqual(["Archive/Eigen/Eigenvalues and Eigenvectors.md"])
    expect(readFileSync(join(dir, "Inbox.md"), "utf8")).toContain("[[Eigenvalues and Eigenvectors#Diagonalization]]")
    await v.trash("Inbox.md")
    expect(readFileSync(join(dir, ".trash/Inbox.md"), "utf8")).toContain("Eigenvalues and Eigenvectors")
    expect(v.files().some((f) => f.path === "Inbox.md")).toBe(false)
  })

  it("creates block refs, previews, tag lists, mentions and daily notes", async () => {
    const dir = copyDemo()
    const v = await open(dir)
    const before = readFileSync(join(dir, "Linear Algebra/02 Linear Maps.md"), "utf8")
    const id = await v.ensureBlockAt("Linear Algebra/02 Linear Maps.md", 18)
    const after = readFileSync(join(dir, "Linear Algebra/02 Linear Maps.md"), "utf8")
    expect(after.replace(` ^${id}`, "")).toBe(before)
    expect(await v.ensureBlockAt("Linear Algebra/02 Linear Maps.md", 18)).toBe(id)
    expect(preview(v, `02 Linear Maps#^${id}`).markdown).toBe("- Three ways to compute the rank of a matrix >>1.\n  - Row echelon form and count the nonzero rows\n  - Maximal number of independent columns\n  - Largest nonzero minor")
    expect(tagged(v, "example").lines.map((l) => l.path)).toEqual(["Linear Algebra/01 Vector Spaces.md"])
    writeFileSync(join(dir, "Notes.md"), "Remember the Pipelining hazards.\n")
    await v.sync()
    const m = unlinked(v, "Rechnerarchitektur/04 Pipelining.md")
    expect(m.map((x) => x.path)).toContain("Notes.md")
    await linkMention(v, "Notes.md", 0, "Rechnerarchitektur/04 Pipelining.md")
    expect(readFileSync(join(dir, "Notes.md"), "utf8")).toBe("Remember the [[04 Pipelining|Pipelining]] hazards.\n")
    expect(await dailyNote(v, new Date(2026, 9, 20))).toBe("Daily/2026-10-20.md")
    expect(readFileSync(join(dir, "Daily/2026-10-20.md"), "utf8")).toBe("# 2026-10-20\n\n## Plan\n- \n\n## Notes\n- \n")
  })

  it("links a mention to the note it was found for, and only where a link can be", async () => {
    const mentions = "---\nabout: my cell\n---\n```\nnew Cell()\n```\n| cell | 1 |\n\n`Cell` %% the\ncell %% Subcell, Cell2, the cell and a cell.\r\n"
    const v = await open(vaultWith({ "Bio/Cell.md": "", "Prison/Cell.md": "", "Prison/Guard.md": mentions, "Empty.md": '---\ntitle: ""\n---\n' }))
    expect(unlinked(v, "Bio/Cell.md").map((m) => m.line)).toEqual([9])
    for (const line of [1, 4, 6, 8]) await linkMention(v, "Prison/Guard.md", line, "Bio/Cell.md")
    await linkMention(v, "Prison/Guard.md", 9, "Empty.md")
    expect(v.read("Prison/Guard.md").content).toBe(mentions)
    await linkMention(v, "Prison/Guard.md", 9, "Bio/Cell.md")
    expect(v.read("Prison/Guard.md").content).toBe(mentions.replace("the cell and", "the [[Bio/Cell|cell]] and"))
    expect(v.backlinks("Bio/Cell.md")).toHaveLength(1)
  })

  it("lists only the lines in which a tag is one", async () => {
    const v = await open(vaultWith({ "a.md": "#Todo ^id\n\n```\n#todo\n```\n| #todo |\n\n#todo/later %% \n#todo %%\n", "b.md": "---\ntags: todo\n---\n" }))
    const { notes, lines } = tagged(v, "#todo")
    expect(lines.map((l) => [l.line, l.text])).toEqual([[0, "#Todo"], [5, "| #todo |"]])
    expect(notes.map((n) => n.path)).toEqual(["b.md"])
  })

  it("finds words in Chinese and Japanese, which have no spaces, and in Hindi", async () => {
    const v = await open(vaultWith({ "Zellen.md": "细胞分裂是生物学的基础\n\nDNA复制\n\n東京タワーに登った\n\nहिन्दी भाषा\n", "分裂.md": "", "其他.md": "没有\n" }))
    const found = (text: string) => v.search(text).map((h) => [h.path, h.snippet])
    expect(found("分裂")).toEqual([
      ["分裂.md", ""],
      ["Zellen.md", "细胞[[[分裂]]]是生物学的基础"],
    ])
    expect(found("分 细胞")).toEqual([["Zellen.md", "[[[细胞]]][[[分]]]裂是生物学的基础"]])
    expect(found("dna复")).toEqual([["Zellen.md", "[[[DNA复]]]制"]])
    expect(found("タワー")).toEqual([["Zellen.md", "東京[[[タワー]]]に登った"]])
    expect(found("裂分")).toEqual([])
    expect(found("हिन्")).toHaveLength(1)
    expect(unlinked(v, "分裂.md").map((l) => l.path)).toEqual(["Zellen.md"])
    await linkMention(v, "Zellen.md", 0, "分裂.md")
    expect(v.read("Zellen.md").content.split("\n")[0]).toBe("细胞[[分裂]]是生物学的基础")
  })

  it("shows the part around the first hit in a long text, which takes no longer with thousands of hits", async () => {
    const v = await open(vaultWith({ "Long.md": `${"text ".repeat(3000)}about Ribosomes and ${"text ".repeat(3000)}`, "Many.md": "a.".repeat(20_000), "Word.md": "b".repeat(9000) }))
    expect(v.search("ribo")[0].snippet).toMatch(/^…[tex ]{30,}about \[\[\[Ribosomes\]\]\] and (text ){10,}te?x?t? ?…$/)
    expect(v.search("b")[0].snippet).toMatch(/^\[\[\[b{100,200}\]\]\]…$/)
    const start = performance.now()
    expect(v.search("a a a a a")[0].snippet).toMatch(/^(\[\[\[a\]\]\]\.){10,}…$/)
    expect(performance.now() - start).toBeLessThan(1500)
  })

  it("takes letters with separate accents, as in names of files on macOS, for the same", async () => {
    const separate = "Übung".normalize("NFD")
    const v = await open(vaultWith({ [`${separate}.md`]: `[[${separate}]] #${separate}\n`, "a.md": "---\naliases: Größe\n---\nDie Übung [[Übung]] #Übung\n", "b.md": `---\ntags: ${separate}\n---\n`, [`Bio/${separate}/c/d.md`]: "[e](../e.md)\n", [`Bio/${separate}/e.md`]: "", "e.md": "" }))
    for (const text of ["Übung", separate]) {
      expect(v.search(text).map((h) => h.path)).toEqual(expect.arrayContaining(["a.md", `${separate}.md`]))
      expect(v.resolve(text, "a.md")).toBe(`${separate}.md`)
      expect(tagged(v, text)).toMatchObject({ notes: [{ path: "b.md" }], lines: [{ path: `${separate}.md` }, { path: "a.md" }] })
    }
    expect(v.resolve("Größe".normalize("NFD"))).toBe("a.md")
    expect(v.files().map((f) => f.title)).toContain("Übung")
    expect(v.backlinks(`${separate}.md`).map((b) => b.path)).toEqual(["a.md"])
    expect(v.backlinks(`Bio/${separate}/e.md`).map((b) => b.path)).toEqual([`Bio/${separate}/c/d.md`])
    expect(v.resolve("Übung/e")).toBe(`Bio/${separate}/e.md`)
    expect(v.lead("e.md", `Bio/${separate}/new.md`, true)?.path).toBe(`Bio/${separate}/e.md`)
    expect(v.tags()).toEqual([{ tag: "Übung", count: 3 }])
  })

  it("finds mentions with separate accents, and in Chinese right next to other letters", async () => {
    const cafe = "Café".normalize("NFD")
    const v = await open(vaultWith({
      [`${cafe}.md`]: "",
      "复制.md": "",
      "DNA.md": "",
      "a.md": `- He\u0301, das ${cafe}, café\n- Cafés, ${cafe}\u030c\n- Ein ${cafe.toUpperCase()}\n`,
      "b.md": "在DNA复制中\n\n复制2次\n\nmDNA复\n\n制复\n",
    }))
    const mentions = (path: string) => unlinked(v, path).map((l) => `${l.path}:${l.line}`)
    expect(mentions(`${cafe}.md`)).toEqual(["a.md:0", "a.md:2"])
    expect(mentions("复制.md")).toEqual(["b.md:0", "b.md:2"])
    expect(mentions("DNA.md")).toEqual(["b.md:0"])
    for (const line of [0, 1, 2]) await linkMention(v, "a.md", line, `${cafe}.md`)
    expect(v.read("a.md").content).toBe(`- He\u0301, das [[${cafe}]], café\n- Cafés, ${cafe}\u030c\n- Ein [[Café|${cafe.toUpperCase()}]]\n`)
    expect(v.backlinks(`${cafe}.md`).map((b) => b.line)).toEqual([0, 2])
    await linkMention(v, "b.md", 0, "复制.md")
    expect(v.read("b.md").content.split("\n")[0]).toBe("在DNA[[复制]]中")
  })

  it("finds a note by its title, file name and aliases, and its lines by a word of them and one of their own", async () => {
    const lines = Array.from({ length: 80 }, (_, i) => `- Zeile ${i}`).join("\n")
    const v = await open(vaultWith({
      "Bio/DNA.md": `---\naliases: [DNS, Erbgut]\n---\n# Desoxyribonukleinsäure\n\n${lines}\n`,
      "Mention.md": "- Viren mit Desoxyribonukleinsäure\n",
      "Leer.md": "---\naliases: Vakuum\n---\n",
    }))
    const found = (text: string) => v.search(text).map((h) => `${h.path}:${h.line}`)
    for (const name of ["DNA", "dns", "Erbgut"]) expect(found(name)).toEqual(["Bio/DNA.md:3"])
    expect(found("Desoxy")).toEqual(["Bio/DNA.md:3", "Mention.md:0"])
    expect(found("Erbgut 42")).toEqual(["Bio/DNA.md:47"])
    expect(found("42 Viren")).toEqual([])
    expect(found("Vakuum")).toEqual(["Leer.md:0"])
    expect(unlinked(v, "Bio/DNA.md").map((l) => l.path)).toEqual(["Mention.md"])
  })

  it("finds lines that have all words before those that have one only in the name of their note", async () => {
    const lines = Array.from({ length: 40 }, (_, i) => `- helix ${i}\n`).join("")
    const v = await open(vaultWith({ "DNA.md": lines, "Long.md": "- A long line about many other things, a helix and in the end also DNA\n" }))
    const found = v.search("DNA helix").map((h) => `${h.path}:${h.line}`)
    expect(found).toEqual(["DNA.md:0", "Long.md:0", ...Array.from({ length: 28 }, (_, i) => `DNA.md:${i + 1}`)])
    expect(v.search("DNA helix", 2)).toHaveLength(2)
  })

  it("keeps the index small under a long heading", async () => {
    const dir = vaultWith({
      "Heading.md": `# ${"Cell ".repeat(8000)}\n${"- a ;; b\n".repeat(1000)}`,
      "Clozes.md": "{{word}} ".repeat(5000),
    })
    const cards = (await open(dir)).cards()
    expect(cards.filter((c) => c.path === "Heading.md")).toHaveLength(1000)
    expect(statSync(join(dir, ".fermate/index.db")).size).toBeLessThan(6_000_000)
  })

  it("does not find block ids", async () => {
    const v = await open(vaultWith({ "a.md": "- cell ^block-a\n\n| b |\n\n^block-b\n\n```\n^block-c\n```\n" }))
    expect(v.search("block").map((h) => h.line)).toEqual([6])
  })

  it("calls a note without a title by its file name", async () => {
    const v = await open(vaultWith({ "a.md": "---\ntitle: \"\"\n---\ntext\n", "b.md": "# \n\n# B\n", "c.md": "---\ntitle: \" \"\n---\n#  \n" }))
    expect(v.files().map((f) => f.title)).toEqual(["a", "B", "c"])
  })

  it("counts a tag once however it is written", async () => {
    const v = await open(vaultWith({ "a.md": "#bio #Bio #chemie\n", "b.md": "---\ntags: [BIO, Chemie]\n---\n", "c.md": "#Bio\n" }))
    expect(v.tags()).toEqual([
      { tag: "bio", count: 3 },
      { tag: "chemie", count: 2 },
    ])
  })

  it("takes operators, quotes and any other characters in a search for what they are", async () => {
    const v = await open(vaultWith({ "a.md": "NEAR(cell) OR title AND x*\n", "b.md": "cell\n" }))
    const found = (text: string) => v.search(text).map((h) => h.path)
    for (const text of ["NEAR(cell", "cell OR", '"cell" AND', "title:x", "cell NOT* near", "-x ^near"]) expect(found(text)).toEqual(text.includes("NOT") ? [] : ["a.md"])
    for (const text of ["", " ", '"', "*", "_", "🙂", "\0", "\u0308", "\ud83d"]) expect(found(text)).toEqual([])
    expect(found("cell \0 🙂 _")).toHaveLength(2)
    expect(found("cell ".repeat(3000))).toHaveLength(2)
  })

  it("shows a line once that links to a note twice", async () => {
    const v = await open(vaultWith({ "DNA.md": "---\naliases: DNS\n---\n", "a.md": "[[DNA]] or [[dns]]\n\n[[DNA]]\n", "b.md": "[[DNA]]\n" }))
    expect(v.backlinks("DNA.md").map((b) => [b.path, b.line])).toEqual([["a.md", 0], ["a.md", 2], ["b.md", 0]])
  })

  it("previews all of a note that is short enough", async () => {
    const lines = Array.from({ length: 40 }, (_, i) => `${i}`)
    const v = await open(vaultWith({
      "Short.md": `---\n---\n\n# Short\n${lines.join("\n")}\n`,
      "Long.md": `${lines.join("\n")}\n40\n`,
      "Rule.md": "---\n---\nbefore\n\n---\nafter\n",
      "Title.md": "# Title",
    }))
    const markdown = (name: string) => preview(v, name).markdown
    expect(markdown("Short")).toBe(lines.join("\n"))
    expect(markdown("Long")).toBe(`${lines.join("\n")}\n…`)
    expect(markdown("Rule")).toBe("before\n\n---\nafter")
    expect(markdown("Title")).toBe("")
  })

  it("hides the ids of blocks but not the exponents of formulas", async () => {
    const formula = "$$\nx ^2\n= y\n^2\n$$"
    const nested = formula.replaceAll("\n", "\n  ")
    const note = (id: (id: string) => string) =>
      [
        `## Area${id(" ^h")}\nr ^2\r\nis it${id(" ^p ")}\r\n`,
        `${formula}\n${id("^m")}\n`,
        `- What? >>\n  ${nested}${id(" ^i")}`,
        `- \`\`\`js${id(" ^c")}\n  a ^b\n  \`\`\``,
        `- #sum $$ x ^2\n  $$${id("\n  ^o")}\n`,
        `The area is $$\nx ^2\n+ y ^2\n$$${id(" ^r")}\n`,
        `E = mc^2\n`,
        `> quote\n> x${id(" ^q")}\n`,
        `~~~\na ^b\n~~~\nend${id("\n^e")}\n`,
      ].join("\n")
    const v = await open(vaultWith({ "a.md": note((id) => id), "open.md": "$$\nx ^2" }))
    const lines = (s: string) => s.split(/\r?\n/).filter((l) => l.trim())
    expect(lines(preview(v, "a").markdown)).toEqual(lines(note(() => "")))
    expect(preview(v, "a#^i").markdown).toBe(`- What? >>\n  ${nested}`)
    expect(preview(v, "open").markdown).toBe("$$\nx ^2")
    expect(v.cards().map((c) => c.back)).toEqual([formula])
    expect(tagged(v, "sum").lines.map((l) => l.text)).toEqual(["- #sum $$ x ^2"])
  })

  it("offers no mention where a link would break something", async () => {
    const text = [
      "## The cell",
      "see [the wall of the\ncell](https://x.org/a) now",
      "A fact.[^cell] and [text][cell]",
      "[^cell]: Source",
      "[cell]: wall.pdf 'The cell'",
      '[a](wall(1).pdf "The cell") and [the `x` cell](<my wall.pdf>)',
      "[![wall](a.png) of a cell](b.pdf)",
      "> [!cell] Osmosis",
      "cell@example.com, www.cell.com",
      "[[wall of a cell",
      "[cell and !cell and $x$ \\cell",
    ].join("\n\n")
    const v = await open(vaultWith({ "Cell.md": "", "a.md": text }))
    expect(unlinked(v, "Cell.md")).toEqual([])
    for (let line = 0; line < 22; line++) await linkMention(v, "a.md", line, "Cell.md")
    expect(v.read("a.md").content).toBe(text)
  })

  it("links the mention behind a label and in the text of a footnote or callout", async () => {
    const text = "- [ ] [wall](a.pdf) (cell)\n\n[^1]: The cell\n\n> [!note] The cell\n> \\[a cell\n"
    const v = await open(vaultWith({ "Cell.md": "", "a.md": text }))
    expect(unlinked(v, "Cell.md").map((m) => m.line)).toEqual([0, 2, 4, 5])
    for (const line of [0, 2, 4, 5]) await linkMention(v, "a.md", line, "Cell.md")
    expect(v.read("a.md").content).toBe(text.replaceAll("cell", "[[Cell|cell]]"))
    expect(v.backlinks("Cell.md")).toHaveLength(4)
  })

  it("offers no mention of a name that no link can hold", async () => {
    const text = "Algebra and Physics] now\n"
    const v = await open(vaultWith({ "[SS24] Maths.md": "# Algebra\n", "B.md": "# Physics] now\n", "a.md": text }))
    for (const path of ["[SS24] Maths.md", "B.md"]) {
      expect(unlinked(v, path)).toEqual([])
      await linkMention(v, "a.md", 0, path)
    }
    expect(v.read("a.md").content).toBe(text)
  })

  it("previews the section of a heading as Obsidian links to it", async () => {
    const note = "intro\n## Definition: Cell (a/b)\nthe unit\n## Wall\n### Parts\nof the wall\n## C# parts\nsharp\n### Parts\nof C\n"
    const v = await open(vaultWith({ "Cell.md": note }))
    const markdown = (anchor: string) => preview(v, `Cell#${anchor}`).markdown
    expect(markdown("Definition Cell (a b)")).toBe("the unit")
    expect(markdown("C# parts")).toBe("sharp\n### Parts\nof C")
    expect(markdown("C parts#Parts")).toBe("of C")
    expect(markdown("Wall#Parts")).toBe("of the wall")
    expect(markdown("Parts#Wall")).toBe(note.trim())
  })

  it("keeps the ids, tags and links on a line when a mention is linked", async () => {
    const line = "- [the cell](a.pdf) #cell/wall >> a cell ^cell-wall\n"
    const v = await open(vaultWith({ "Cell.md": "", "a.md": line, "b.md": "- #cell >> [cell](a.pdf) ^cell\n" }))
    await v.grade("cell-wall:f", 3)
    expect(unlinked(v, "Cell.md").map((m) => m.path)).toEqual(["a.md"])
    for (const path of ["a.md", "b.md"]) await linkMention(v, path, 0, "Cell.md")
    expect(v.read("a.md").content).toBe(line.replace("a cell", "a [[Cell|cell]]"))
    expect(v.read("b.md").content).toBe("- #cell >> [cell](a.pdf) ^cell\n")
    expect(v.cards().map((c) => v.state(c.key)?.card.reps)).toEqual([1, undefined])
  })

  it("gives a second attachment of the same name its own place", async () => {
    const v = await open(vaultWith({}))
    const save = (name: string) => saveAttachment(v, name, Buffer.from(name))
    expect([await save("a/b:  c.png"), await save("a-b- c.png"), await save("LICENSE"), await save("LICENSE"), await save(" ")]).toEqual([
      "Attachments/a-b- c.png",
      "Attachments/a-b- c 2.png",
      "Attachments/LICENSE",
      "Attachments/LICENSE 2",
      "Attachments/file",
    ])
  })

  it("never overwrites with a plan, not even its own files, and applies it only once", async () => {
    const dir = vaultWith({ "a.md": "mine", "Bio/b.md": "same", "c/d.md": "folder" })
    const v = await open(dir)
    const files = [["a.md", "1"], ["./a.md", "2"], ["a.md", "2"], ["Bio/b.md", "same"], ["new.md", "3"], ["new.md", "4"], ["c", "5"]]
    const plan = { ...emptyPlan(), files: files.map(([path, content]) => ({ path, content })) }
    await expect(applyPlan(v, { ...plan, files: [...plan.files, { path: "../b.md", content: "" }] })).rejects.toThrow("Invalid path")
    const before = snapshot(dir)
    const steps = resolvePlan(v, plan)
    expect(snapshot(dir)).toEqual(before)
    expect(steps.map((s) => [s.action, s.target])).toEqual([
      ["rename", "a (imported).md"],
      ["rename", "a (imported 2).md"],
      ["skip", "a (imported 2).md"],
      ["skip", "Bio/b.md"],
      ["write", "new.md"],
      ["rename", "new (imported).md"],
      ["rename", "c (imported)"],
    ])
    expect((await applyPlan(v, plan)).renamed.map((r) => r.to)).toEqual(steps.filter((s) => s.action === "rename").map((s) => s.target))
    const after = snapshot(dir)
    for (const [path, content] of before) expect(after.get(path), path).toEqual(content)
    for (const [i, s] of steps.entries()) expect(after.get(s.target)?.toString(), s.target).toBe(files[i][1])
    expect(v.files().map((f) => f.path)).toEqual([...after.keys()].sort())
    expect(await applyPlan(v, plan)).toMatchObject({ written: [], renamed: [] })
    expect(snapshot(dir)).toEqual(after)
  })

  it("writes nothing of a plan that leads out of the vault through a link, or into a file", async () => {
    const [dir, outside] = [vaultWith({ LICENSE: "mine" }), vaultWith({})]
    symlinkSync(outside, join(dir, "Linked"))
    const v = await open(dir)
    for (const path of ["Linked/b.md", "Linked/new/b.md", "LICENSE/b.md"]) {
      const plan = { ...emptyPlan(), files: ["a.md", path].map((path) => ({ path, content: "x" })) }
      expect(() => resolvePlan(v, plan), path).toThrow("is a link or a file")
      await expect(applyPlan(v, plan), path).rejects.toThrow("is a link or a file")
    }
    expect([readdirSync(outside), v.files().map((f) => f.path), existsSync(join(dir, "a.md"))]).toEqual([[], ["LICENSE"], false])
  })

  it("keeps the files of both when two programs apply a plan at once", async () => {
    const dir = vaultWith({})
    const script = `import { Vault } from ${JSON.stringify(join(import.meta.dirname, "vault.ts"))}
      import { applyPlan } from ${JSON.stringify(join(import.meta.dirname, "plan.ts"))}
      const [dir, name] = process.argv.slice(1)
      const v = await Vault.open(dir)
      const files = Array.from({ length: 300 }, (_, i) => ({ path: i + ".md", content: name }))
      console.log("ready")
      process.stdin.once("data", async () => {
        await applyPlan(v, { files, reviews: [], warnings: [] })
        await v.close()
        process.exit()
      })`
    const programs = ["a", "b"].map((name) => spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, dir, name], { stdio: ["pipe", "pipe", "inherit"] }))
    await Promise.all(programs.map((p) => once(p.stdout, "data")))
    for (const p of programs) p.stdin.write("go")
    expect(await Promise.all(programs.map((p) => once(p, "exit")))).toEqual([[0, null], [0, null]])
    const files = snapshot(dir)
    const contents = Array.from({ length: 300 }, (_, i) => [`${i}.md`, `${i} (imported).md`].map((path) => files.get(path)?.toString()).sort())
    expect(contents).toEqual(Array.from({ length: 300 }, () => ["a", "b"]))
  }, 60_000)

  it("changes only the case or the Unicode form of a name, which is the same file on macOS and Windows", async () => {
    const [nfd, nfc] = ["NFD", "NFC"].map((form) => `Bio/Zellkörper.md`.normalize(form))
    const dir = vaultWith({ "bio/cell.md": CARD, [nfd.replace("Bio", "bio")]: "- a >> b\n", "links.md": "[[bio/cell]]\n" })
    const v = await open(dir)
    expect((await v.rename("bio/cell.md", "bio/Cell")).path).toBe("bio/Cell.md")
    expect((await v.renameFolder("bio", "Bio")).moved).toEqual(["Bio/Cell.md", nfd])
    expect((await v.rename(nfd, nfc)).path).toBe(nfc)
    expect([...snapshot(dir).keys()].sort()).toEqual(["Bio/Cell.md", nfc, "links.md"])
    expect(v.backlinks("Bio/Cell.md")).toHaveLength(1)
    await expectAsOnDisk(v, dir)
  })

  it("has every note once when it is written under a name in another case or Unicode form", async () => {
    const nfd = "Zellkörper.md".normalize("NFD")
    const dir = vaultWith({ "Bio/Cell.md": "- a >> b\n", [nfd]: "- c >> d\n" })
    const v = await open(dir)
    await v.append("bio/cell.md", "- e >> f")
    await v.append("bio/new.md", "- g >> h")
    await v.append(nfd.normalize("NFC"), "- i >> j")
    await applyPlan(v, { ...emptyPlan(), files: [{ path: "BIO/plan.md", content: "- k >> l\n" }] })
    await expectAsOnDisk(v, dir)
  })

  it("notices when another program changes the case of a name", async () => {
    const dir = vaultWith({ "cell.md": CARD, "bio/deep/a.md": "- a >> b\n" })
    const v = await open(dir, true)
    renameSync(join(dir, "cell.md"), join(dir, "Cell.md"))
    await expectAsOnDisk(v, dir)
    renameSync(join(dir, "bio"), join(dir, "Bio"))
    await expectAsOnDisk(v, dir)
  })

  it("keeps what an editor saves while the note is renamed or put in the trash", async () => {
    const dir = vaultWith({})
    const v = await open(dir)
    for (const move of [() => v.rename("a.md", "b.md"), () => v.trash("a.md")]) {
      writeFileSync(join(dir, "a.md"), "0       ")
      const editor = await start(
        `let saves = 0
        running()
        while (fs.existsSync("a.md")) {
          try {
            const file = fs.openSync("a.md", "r+")
            fs.writeSync(file, String(saves + 1), 0)
            fs.closeSync(file)
            saves++
          } catch {}
        }
        console.log(saves)`,
        dir,
      )
      const { path } = await move()
      expect(readFileSync(join(dir, path), "utf8").trim()).toBe(await editor.out())
    }
  }, 20_000)

  it("keeps what an editor saves while an edit writes the note", async () => {
    const dir = vaultWith({ "a.md": "start\n" })
    const v = await open(dir)
    let runs = 0
    await v.edit("a.md", (source) => {
      if (runs++ === 0) writeFileSync(join(dir, "a.md"), `${source}typed\n`)
      return `${source}added\n`
    })
    expect(v.read("a.md").content).toBe("start\ntyped\nadded\n")
    expect(readdirSync(dir).sort()).toEqual([".fermate", "a.md"])
  })

  it.each<[string, (v: Vault) => Promise<unknown>, (text: string) => string]>([
    ["an append", (v) => v.append("a.md", "- new"), (text) => `${text}- new\n`],
    ["a new property", (v) => v.updateFrontmatter("a.md", { exam: "2030-01-01" }), (text) => setFrontmatter(text, { exam: "2030-01-01" })],
    ["the first review of a card", (v) => v.grade(v.cards()[0].key, 3), (text) => text],
    ["a changed link", (v) => v.rename("Cell.md", "Zelle.md"), (text) => text.replace("Cell", "Zelle")],
  ])("keeps all that another program is writing with %s", async (_, change, expected) => {
    const text = `[[Cell]]\n${"- one >> two\n".repeat(300)}`
    const dir = vaultWith({ "a.md": text, "Cell.md": "" })
    const v = await open(dir)
    const editor = await start(saveInParts("a.md", `${text}typed\n`), dir)
    await change(v)
    await editor.out()
    expect(v.read("a.md").content.replace(/ \^g-\w{6}/, "")).toBe(expected(`${text}typed\n`))
    expect(readdirSync(dir)).toHaveLength(3)
  })

  it("keeps all that another program is writing into an empty note from Fermate", async () => {
    const dir = vaultWith({})
    const v = await open(dir)
    await v.write("a.md", "", null)
    const editor = await start(saveInParts("a.md", "half and half\n"), dir)
    await v.append("a.md", "mine")
    await editor.out()
    expect(v.read("a.md").content).toBe("half and half\nmine\n")
  })

  it("compares a save with all of the note that another program is writing", async () => {
    const dir = vaultWith({ "a.md": "old\n" })
    const v = await open(dir)
    const { hash } = v.read("a.md")
    const editor = await start(saveInParts("a.md", "half and half\n"), dir)
    await expect(v.write("a.md", "mine\n", hash)).rejects.toMatchObject({ current: "half and half\n" })
    await editor.out()
    expect(v.read("a.md").content).toBe("half and half\n")
  })

  it("copies all of a note that another program is writing to another file system", async () => {
    const dir = vaultWith({ "a.md": CARD })
    const v = await open(dir)
    const { renameSync: rename } = fs
    const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(from).endsWith(".md")) throw diskError("EXDEV")
      rename(from, to)
    })
    syncBuiltinESMExports()
    try {
      const editor = await start(saveInParts("a.md", `${CARD}typed\n`), dir)
      await v.rename("a.md", "b.md")
      await editor.out()
    } finally {
      spy.mockRestore()
      syncBuiltinESMExports()
    }
    expect([...snapshot(dir)]).toEqual([["b.md", Buffer.from(`${CARD}typed\n`)]])
  })

  it.each([
    ["at the last moment", 0],
    ["on a disk whose clock is behind", 5000],
  ])("keeps what another program writes that empties the note %s", async (_, ahead) => {
    const dir = vaultWith({ "a.md": "old\n" })
    const v = await open(dir)
    const { renameSync: rename } = fs
    const now = Date.now
    let saves = 0
    const save = () => {
      if (saves++) return
      const file = fs.openSync(join(dir, "a.md"), "w")
      setTimeout(() => (fs.writeSync(file, "typed\n"), fs.closeSync(file)), 50)
    }
    const spies = [
      vi.spyOn(Date, "now").mockImplementation(() => now() + ahead),
      vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
        if (!ahead) save()
        rename(from, to)
      }),
    ]
    syncBuiltinESMExports()
    try {
      if (ahead) save()
      await v.append("a.md", "mine")
    } finally {
      for (const spy of spies) spy.mockRestore()
      syncBuiltinESMExports()
    }
    expect(v.read("a.md").content).toBe("typed\nmine\n")
    expect(readdirSync(dir)).toEqual([".fermate", "a.md"])
  })

  it("keeps the cards of a note while another program writes it", async () => {
    const dir = vaultWith({ "a.md": CARD })
    const [watched, other] = [await open(dir, true), await open(dir)]
    const editor = await start(saveInParts("a.md", `${CARD}- c >> d\n`), dir)
    let ends = false
    const written = editor.out().finally(() => (ends = true))
    const fewest: number[] = []
    while (!ends || watched.cards().length < 2) {
      fewest.push(watched.cards().length)
      await new Promise((r) => setTimeout(r, 5))
      if (fewest.length === 1) await other.sync()
    }
    await written
    expect(Math.min(...fewest)).toBe(1)
    expect(other.cards()).toHaveLength(2)
  })

  it.each([
    ["where no time can be set", 0],
    ["on a disk whose clock is ahead", 100],
  ])("knows its own writes at once %s", async (_, ahead) => {
    const dir = vaultWith({ "a.md": "- a >> b\n", "b.md": "# b\n", "Cell.md": "" })
    const v = await open(dir)
    const now = Date.now
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() - ahead)
    const times = vi.spyOn(fs, "futimesSync")
    if (!ahead)
      times.mockImplementation(() => {
        throw diskError("EPERM")
      })
    syncBuiltinESMExports()
    try {
      expect((await v.grade(v.cards()[0].key, 3)).reps).toBe(1)
      await v.append("b.md", "- c >> d [[Cell]]")
      expect(v.cards()).toHaveLength(2)
      await v.rename("Cell.md", "Zelle.md")
      expect(v.read("b.md").content).toBe("# b\n- c >> d [[Zelle]]\n")
      const start = performance.now()
      for (let i = 0; i < 10; i++) await v.append("b.md", "more")
      expect(performance.now() - start).toBeLessThan(1500)
    } finally {
      clock.mockRestore()
      times.mockRestore()
      syncBuiltinESMExports()
    }
  })

  it.each([
    ["just now", 0],
    ["by a device whose clock is ahead", 60],
  ])("writes no version that is older than the one from %s", async (_, ahead) => {
    const dir = vaultWith({ "a.md": "old\n" })
    const v = await open(dir)
    const note = join(dir, "a.md")
    writeFileSync(note, "typed\n")
    const time = Date.now() / 1000 + ahead
    if (ahead) utimesSync(note, time, time)
    const before = fs.statSync(note).mtimeMs
    await v.append("a.md", "mine")
    expect(fs.statSync(note).mtimeMs).toBeGreaterThan(before)
  })

  it("shows what another program adds to a note all the time", async () => {
    const dir = vaultWith({ "a.md": CARD })
    const v = await open(dir, true)
    const start = performance.now()
    const cards: number[] = []
    for (let i = 0; performance.now() - start < 3000; i++) {
      appendFileSync(join(dir, "a.md"), `- c${i} >> d\n`)
      await new Promise((r) => setTimeout(r, i % 2 ? 30 : 120))
      cards.push(v.cards().length)
    }
    const third = cards.length / 3
    expect(cards[Math.ceil(2 * third)]).toBeGreaterThan(third / 2)
    expect(cards).toEqual(cards.toSorted((a, b) => a - b))
  })

  it("renames a note while others that link to it arrive one after the other", async () => {
    const names = Array.from({ length: 40 }, (_, i) => `${i}.md`)
    const dir = vaultWith({ "Cell.md": "", ...Object.fromEntries(names.map((name) => [name, "[[Cell]]\n"])) })
    const v = await open(dir)
    const copy = await start(
      `running()
      for (let i = 0; i < 40; i++) {
        fs.writeFileSync(i + ".md", "[[Cell]] newer\\n")
        await new Promise((r) => setTimeout(r, 50))
      }`,
      dir,
    )
    await v.rename("Cell.md", "Zelle.md")
    await copy.out()
    expect(names.map((name) => v.read(name).content)).toEqual(names.map(() => "[[Zelle]] newer\n"))
  })

  it("gives up a rename while notes that link to it never stop arriving", async () => {
    const names = Array.from({ length: 150 }, (_, i) => `${i}.md`)
    const dir = vaultWith({ "Cell.md": "", ...Object.fromEntries(names.map((name) => [name, "[[Cell]]\n"])) })
    const v = await open(dir)
    const copy = await start(
      `running()
      for (let i = 0; i < 150; i++) {
        fs.writeFileSync(i + ".md", "[[Cell]] newer\\n")
        await new Promise((r) => setTimeout(r, 100))
      }`,
      dir,
    )
    const begin = performance.now()
    await expect(v.rename("Cell.md", "Zelle.md")).rejects.toThrow("Conflict")
    expect(performance.now() - begin).toBeLessThan(12_000)
    await copy.out()
    expect(names.map((name) => v.read(name).content)).toEqual(names.map(() => "[[Cell]] newer\n"))
  }, 30_000)

  it("answers soon if notes begin to arrive once a rename has changed the first link", async () => {
    const names = Array.from({ length: 400 }, (_, i) => `${i + 100}.md`)
    const dir = vaultWith({ "Cell.md": "", ...Object.fromEntries(names.map((name) => [name, "[[Cell]]\n"])) })
    const v = await open(dir)
    const copy = await start(
      `running()
      while (!fs.existsSync(".go") && performance.now() < 20_000) {}
      for (let i = 101; i < 500; i++) {
        fs.writeFileSync(i + ".md", "[[Cell]] newer\\n")
        if (i > 250) await new Promise((r) => setTimeout(r, 40))
      }`,
      dir,
    )
    let [last, silent] = [performance.now(), 0]
    const beat = setInterval(() => {
      silent = Math.max(silent, performance.now() - last)
      last = performance.now()
    }, 10)
    const { renameSync: rename } = fs
    const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (!existsSync(join(dir, ".go"))) {
        writeFileSync(join(dir, ".go"), "")
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40)
      }
      rename(from, to)
    })
    syncBuiltinESMExports()
    try {
      await expect(v.rename("Cell.md", "Zelle.md")).rejects.toThrow("Conflict")
      await new Promise((r) => setTimeout(r, 50))
    } finally {
      clearInterval(beat)
      spy.mockRestore()
      syncBuiltinESMExports()
    }
    expect(silent).toBeLessThan(4000)
    await copy.out()
    expect(names.map((name) => v.read(name).content)).toEqual(names.map((name) => (name === "100.md" ? "[[Cell]]\n" : "[[Cell]] newer\n")))
  }, 30_000)

  it.each([false, true])("changes a note whose second name cannot be opened, unless another program goes on writing: %s", async (writes) => {
    const dir = vaultWith({ "a.md": "old\n" })
    const v = await open(dir)
    const editor = await start(
      `const file = fs.openSync("a.md", "a")
      running()
      while (!fs.existsSync(".go") && performance.now() < 20_000) await new Promise((r) => setTimeout(r, 5))
      await new Promise((r) => setTimeout(r, 60))
      if (${writes}) fs.writeSync(file, "typed\\n")`,
      dir,
    )
    const { openSync } = fs
    // SMB under Linux does this while another program has the file open.
    const spy = vi.spyOn(fs, "openSync").mockImplementation((path, flags, mode) => {
      if (!String(path).endsWith(".tmp") || flags !== "r") return openSync(path, flags, mode)
      writeFileSync(join(dir, ".go"), "")
      throw Object.assign(diskError("EINVAL"), { syscall: "open" })
    })
    syncBuiltinESMExports()
    try {
      const append = v.append("a.md", "mine")
      await (writes ? expect(append).rejects.toThrow("EINVAL") : append)
    } finally {
      spy.mockRestore()
      syncBuiltinESMExports()
    }
    await editor.out()
    expect(v.read("a.md").content).toBe(writes ? "old\ntyped\n" : "old\nmine\n")
    expect(readdirSync(dir).sort()).toEqual([".fermate", ".go", "a.md"])
  })

  it("gives up on a note that another program never stops changing, and leaves it to that one", async () => {
    const dir = vaultWith({ "Cell.md": "", "a.md": "[[Cell]]\n", "b.md": "[[Cell]]\n" })
    const v = await open(dir)
    const start = Date.now()
    let saves = 0
    const save = () => {
      // The test has an end also if the vault does not give up.
      if (Date.now() - start < 10_000) writeFileSync(join(dir, "b.md"), `[[Cell]] ${++saves}\n`)
      if (v.read("a.md").content === "[[Zelle]]\n") appendFileSync(join(dir, "a.md"), "typed\n")
    }
    for (const change of [() => v.append("b.md", "mine"), () => v.rename("Cell.md", "Zelle.md")]) {
      await withFlush(save, () => expect(change()).rejects.toMatchObject({ path: "b.md", current: expect.stringContaining("[[Cell]] ") }))
      expect(v.read("b.md").content).toBe(`[[Cell]] ${saves}\n`)
    }
    expect(v.read("a.md").content).toBe("[[Cell]]\ntyped\n")
    expect(readdirSync(dir)).toEqual([".fermate", "Cell.md", "a.md", "b.md"])
  }, 30_000)

  it.each([true, false])("keeps a file that another program adds under the name of an attachment or an import that is written (hard links: %s)", async (canLink) => {
    const dir = vaultWith({ "Attachments/a.png": "", "Bio/a.md": "" })
    const v = await open(dir)
    const read = (path: string) => readFileSync(join(dir, path), "utf8")
    const takes = (path: string) => () => {
      if (!existsSync(join(dir, path))) writeFileSync(join(dir, path), "theirs")
    }
    const link = vi.spyOn(fs, "linkSync")
    if (!canLink)
      link.mockImplementation(() => {
        throw diskError("EPERM")
      })
    try {
      await withFlush(takes("Attachments/cell.png"), async () => expect(await saveAttachment(v, "cell.png", Buffer.from("mine"))).toBe("Attachments/cell 2.png"))
      const plan = { ...emptyPlan(), files: [{ path: "Bio/Cell.md", content: "mine" }] }
      await withFlush(takes("Bio/Cell.md"), async () => expect((await applyPlan(v, plan)).renamed).toEqual([{ from: "Bio/Cell.md", to: "Bio/Cell (imported).md" }]))
    } finally {
      link.mockRestore()
      syncBuiltinESMExports()
    }
    expect(["Attachments/cell.png", "Attachments/cell 2.png", "Bio/Cell.md", "Bio/Cell (imported).md"].map(read)).toEqual(["theirs", "mine", "theirs", "mine"])
    expect(readdirSync(join(dir, "Attachments"))).toHaveLength(3)
  })

  it("copies what another program saves while a file goes to another file system", async () => {
    const dir = vaultWith({ "Cell.md": CARD })
    const v = await open(dir)
    const { renameSync: rename } = fs
    const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(from).endsWith(".md")) throw diskError("EXDEV")
      rename(from, to)
    })
    let saves = 0
    try {
      await withFlush(() => saves < 5 && writeFileSync(join(dir, "Cell.md"), `${++saves}`), () => v.rename("Cell.md", "Zelle.md"))
      expect([...snapshot(dir)]).toEqual([["Zelle.md", Buffer.from("5")]])
      const start = Date.now()
      const save = () => Date.now() - start < 10_000 && writeFileSync(join(dir, "Zelle.md"), `${++saves}`)
      await withFlush(save, () => expect(v.rename("Zelle.md", "Cell.md")).rejects.toBeInstanceOf(ConflictError))
      expect([...snapshot(dir)]).toEqual([["Zelle.md", Buffer.from(`${saves}`)]])
    } finally {
      spy.mockRestore()
      syncBuiltinESMExports()
    }
  }, 30_000)

  it("copies a file to another file system", async () => {
    const dir = vaultWith({ "Cell.md": CARD })
    const v = await open(dir)
    const { renameSync: rename } = fs
    fs.renameSync = (from, to) => {
      if (String(from).endsWith("Cell.md")) throw Object.assign(new Error("EXDEV"), { code: "EXDEV" })
      rename(from, to)
    }
    syncBuiltinESMExports()
    try {
      await v.rename("Cell.md", "Bio/Zelle.md")
    } finally {
      fs.renameSync = rename
      syncBuiltinESMExports()
    }
    expect([...snapshot(dir)].map(([path, content]) => [path, content.toString()])).toEqual([["Bio/Zelle.md", CARD]])
  })

  it("changes a block while other programs move it", async () => {
    const dir = vaultWith({ "a.md": "- one ^b-1\n", "c.md": "- two ^b-2\n" })
    const v = await open(dir)
    const mover = await start(
      `const v = await Vault.open(".")
      running()
      for (let i = 0; i < 50; i++) {
        await v.rename("a.md", "b.md")
        await v.rename("b.md", "a.md")
      }
      await v.close()
      fs.writeFileSync("done", "")`,
      dir,
    )
    let updates = 0
    while (!fs.existsSync(join(dir, "done"))) {
      await v.updateBlock("b-1", `new ${++updates}`)
      await new Promise((r) => setTimeout(r, 1))
    }
    await mover.out()
    expect(v.read("a.md").content).toBe(`- new ${updates} ^b-1\n`)

    writeFileSync(join(dir, "c.md"), "")
    writeFileSync(join(dir, "d.md"), "- two ^b-2\n")
    expect((await v.updateBlock("b-2", "new")).path).toBe("d.md")
    expect(v.read("d.md").content).toBe("- new ^b-2\n")
    await expect(v.updateBlock("b-3", "new")).rejects.toThrow("Block not found")
  }, 30_000)

  it("lists links, tags and mentions while another program deletes notes", async () => {
    const note = "[[Cell]] #bio\n\nThe cell.\n"
    const dir = vaultWith({ "Cell.md": CARD, "a.md": note, "b.md": note, "c.md": "a cell\n", "d.md": "a cell\n" })
    const v = await open(dir)
    for (const path of ["a.md", "c.md"]) rmSync(join(dir, path))
    expect(v.backlinks("Cell.md").map((b) => b.path)).toEqual(["b.md"])
    expect(tagged(v, "bio").lines.map((l) => l.path)).toEqual(["b.md"])
    expect(unlinked(v, "Cell.md").map((l) => l.path)).toEqual(["d.md"])
  })

  it("keeps working when something like git clean deletes the folder of the index", async () => {
    const dir = vaultWith({ "a.md": CARD, "b.md": "- a >> b\n" })
    const v = await open(dir)
    rmSync(join(dir, ".fermate"), { recursive: true })
    await v.append("a.md", "- new >> card")
    rmSync(join(dir, ".fermate"), { recursive: true })
    await v.grade(KEY, 3)
    const other = await open(dir)
    for (const vault of [v, other]) {
      expect(vault.cards()).toHaveLength(3)
      expect(vault.state(KEY)?.history).toHaveLength(1)
    }
    rmSync(dir, { recursive: true })
    await expect(v.append("a.md", "x")).rejects.toThrow()
    expect(fs.existsSync(dir)).toBe(false)
  })

  it("takes a card from the note and not from the copy that a sync or the user made", async () => {
    const old = "- Nucleus >> old ^g-aaaaaa\n"
    const copies = ["Bio 2/Cell.md", "Bio copy/Cell.md", "Bio/Cell 2.md", "Bio/Cell (conflicted copy 2026-12-01).md", "Bio/Cell-PC.md", "Bio/Cell.sync-conflict-20261201-101010-ABCDEFG.md"]
    const dir = vaultWith({ "Bio/Cell.md": CARD, ...Object.fromEntries(copies.map((path) => [path, old])) })
    const v = await open(dir)
    expect(v.cards().map((c) => [c.path, c.back])).toEqual([["Bio/Cell.md", "DNA"]])
    expect((await v.updateBlock("g-aaaaaa", "Nucleus >> RNA")).path).toBe("Bio/Cell.md")
  })

  it("deletes what a killed program left behind, but not what another one is writing", async () => {
    const [left, written, foreign] = [".0123456789abcdef.tmp", ".fedcba9876543210.tmp", ".backup.tmp"]
    const dir = vaultWith({ [`Bio/${left}`]: "half", [`Bio/${written}`]: "half", [`Bio/${foreign}`]: "mine" })
    for (const name of [left, foreign]) utimesSync(join(dir, "Bio", name), new Date(0), new Date(0))
    await open(dir)
    expect(readdirSync(join(dir, "Bio")).sort()).toEqual([foreign, written])
  })

  it("exam mode keeps every due date before the exam", async () => {
    const dir = copyDemo()
    const now = new Date(2026, 9, 19, 10)
    const v = await open(dir)
    const la = v.cards().filter((c) => c.course === "Linear Algebra").slice(0, 5)
    for (const c of la) {
      const g = await v.grade(c.key, 4, { now })
      expect(new Date(g.due!).getTime()).toBeLessThanOrEqual(new Date(2026, 10, 8).getTime())
    }
  })
})

async function waitFor(fn: () => boolean, ms = 4000) {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error("timeout")
    await new Promise((r) => setTimeout(r, 25))
  }
}

it("goes on in the folder of a vault from when Fermate was called Gyrus", async () => {
  const dir = vaultWith({ "a.md": CARD, ".gyrus/reviews.jsonl": reviewLine("1", "2026-01-01"), ".gyrus/reviews (1).jsonl": reviewLine("2", "2026-01-02") })
  const v = await open(dir, true)
  expect(v.state(KEY)!.history).toHaveLength(2)
  await v.grade(KEY, 3)
  expect(readFileSync(join(dir, ".gyrus/reviews.jsonl"), "utf8").trim().split("\n")).toHaveLength(2)
  appendFileSync(join(dir, ".gyrus/reviews.jsonl"), reviewLine("3", "2026-01-03"))
  await waitFor(() => v.state(KEY)!.history.length === 4)
  expect(existsSync(join(dir, ".fermate"))).toBe(false)
  expect(existsSync(join((await open(vaultWith({ "a.md": CARD }))).root, ".gyrus"))).toBe(false)
})
