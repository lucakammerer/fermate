import { spawn } from "node:child_process"
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Vault } from "../../packages/core/src/node/index"
import { it } from "vitest"
import { AnkiConnect, syncAnki } from "../../packages/anki/src/connect"
import { MockAnki } from "../../packages/anki/src/mock"

const LINES = Array.from({ length: 200 }, (_, i) => `- Card ${i} >> answer ${i} ^g-${String(i).padStart(6, "0")}\n`).join("")
const folder = () => mkdtempSync(join(tmpdir(), "check-"))
const say = (name: string, x: unknown) => console.log(`== ${name}: ${JSON.stringify(x)}`)
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Like Obsidian: the file is emptied, and its text comes a little later. `half` is already there when `act` runs. */
async function during(path: string, half: string, rest: string, act: () => Promise<unknown>) {
  const fd = openSync(path, "w")
  if (half) writeSync(fd, half)
  const result = await act().then(() => "done", (e: Error) => `refused: ${e.message}`)
  writeSync(fd, rest)
  closeSync(fd)
  const text = readFileSync(path, "utf8")
  return { result, "bytes that were to be there": (half + rest).length, "bytes that are there": text.length, start: text.slice(0, 60) }
}

it("TypeScript: writes to a note that another program is writing", async () => {
  const dir = folder()
  const note = join(dir, "Inbox.md")
  writeFileSync(note, LINES)
  const vault = await Vault.open(dir)
  say("append", await during(note, "", LINES, () => vault.append("Inbox.md", "- new")))
  writeFileSync(note, LINES)
  await vault.sync()
  const plain = LINES.replace(/ \^g-\d+/g, "")
  writeFileSync(note, plain)
  await vault.sync()
  const { key } = vault.cards()[3]
  say("grade, half of the note there", await during(note, plain.slice(0, 3000), plain.slice(3000), () => vault.grade(key, 3)))
  writeFileSync(note, LINES)
  await vault.sync()
  say("exam date, half there", await during(note, LINES.slice(0, 3000), LINES.slice(3000), () => vault.updateFrontmatter("Inbox.md", { exam: "2030-01-01" })))
  writeFileSync(note, LINES)
  await vault.sync()
  const { hash } = vault.read("Inbox.md")
  say("save of the web app", await during(note, "", LINES, () => vault.write("Inbox.md", `${LINES}typed\n`, hash)))
  await vault.close()
})

it("Anki sync while a note is empty", async () => {
  const dir = folder()
  writeFileSync(join(dir, "Bio.md"), LINES)
  writeFileSync(join(dir, "Other.md"), "- Other >> card ^g-zzzzzz\n")
  const vault = await Vault.open(dir)
  const mock = new MockAnki()
  const url = await mock.listen()
  await syncAnki(vault, { client: new AnkiConnect(url) })
  const before = mock.notes.size
  const fd = openSync(join(dir, "Bio.md"), "w")
  const report = await syncAnki(vault, { client: new AnkiConnect(url) })
  writeSync(fd, LINES)
  closeSync(fd)
  say("Anki", { before, after: mock.notes.size, deleted: report.deleted, skipped: report.skipped })
  await vault.close()
  await mock.close()
})

it("Rust: the same", async () => {
  const program = "target/debug/fermate-server"
  if (!existsSync(program)) return say("Rust", "not built")
  const dir = folder()
  const note = join(dir, "Inbox.md")
  writeFileSync(note, LINES)
  const server = spawn(program, { env: { ...process.env, FERMATE_VAULT: dir, PORT: "4799" }, stdio: "inherit" })
  const post = async (path: string, body: unknown) => {
    const r = await fetch(`http://127.0.0.1:4799${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
  }
  for (let i = 0; i < 100 && !(await fetch("http://127.0.0.1:4799/api/health").then((r) => r.ok, () => false)); i++) await pause(100)
  say("Rust append", await during(note, "", LINES, () => post("/api/append", { path: "Inbox.md", markdown: "- new" })))
  server.kill()
}, 60_000)
