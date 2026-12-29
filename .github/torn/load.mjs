/* eslint-disable no-undef */
// node load.mjs <typescript|rust> <append|grade|rename> <lanes> <seconds>
import { fork, spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const [core, op, lanes, seconds] = process.argv.slice(2)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = () => performance.timeOrigin + performance.now()
const total = { attempts: 0, overlapping: 0, "text gone": 0, "of these after a pause of over 200 ms": 0, "pauses of over 200 ms": 0, "line of the editor gone": 0, "line, id or link of Fermate gone": 0, "review whose card has no id": 0, refused: 0 }
const examples = []
const times = []
const busy = []

async function lane(n) {
  const dir = mkdtempSync(join(tmpdir(), "load-"))
  const note = join(dir, "a.md")
  const read = () => readFileSync(note, "utf8")
  const base = Array.from({ length: 200 }, (_, i) => `- line ${i} of the note >> answer ${i}\n`).join("")
  const plain = (text) => text.replace(/ \^g-\w{6}/g, "")
  writeFileSync(note, base)
  for (const name of ["Cell", "Other"]) writeFileSync(join(dir, `${name}.md`), "x\n")
  const port = 4800 + n
  const env = { ...process.env, FERMATE_VAULT: dir, PORT: String(port) }
  const server = core === "rust" ? spawn("target/debug/fermate-server", { env, stdio: ["ignore", "ignore", "inherit"] }) : spawn("node", ["packages/cli/dist/fermate.js", "serve", "-p", String(port)], { env, stdio: ["ignore", "ignore", "inherit"] })
  const call = async (method, path, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) })
    if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 80)}`)
    return r.json()
  }
  while (!(await call("GET", "/api/cards?path=a.md").then((c) => c.length === 200, () => false))) await sleep(100)
  const editor = fork(join(import.meta.dirname, "editor.mjs"))
  let link = "Cell"
  const act = async (i) => {
    if (op === "append") {
      await call("POST", "/api/append", { path: "a.md", markdown: `web ${i}.` })
      return () => read().includes(`web ${i}.\n`)
    }
    if (op === "rename") {
      const to = `Cell ${i}`
      const from = link
      await call("POST", "/api/rename", { from: `${from}.md`, to: `${to}.md` })
      link = to
      return () => read().includes(`[[${to}]]`)
    }
    const cards = await call("GET", "/api/cards?path=a.md")
    const card = cards.find((c) => !c.blockId)
    if (!card) throw new Error("no cards")
    const graded = await call("POST", "/api/grade", { key: card.key, rating: 3 })
    return () => read().includes(` ^${graded.key.split(":")[0]}`)
  }
  const end = Date.now() + seconds * 1000
  let usual = 5
  for (let i = 0; Date.now() < end; i++) {
    if (op === "rename" || i % 100 === 0) writeFileSync(note, op === "rename" ? `[[${link}]]\n${base}` : base)
    // The index has the note and the note rests, so the change starts at once and meets the save in all of its steps.
    await sleep(op === "append" ? 330 : 650)
    if (i < 10) {
      const start = now()
      await act(`start ${i}`)
      times.push(now() - start)
      usual = times.toSorted((a, b) => a - b)[times.length >> 1]
      continue
    }
    const kind = Math.random()
    const gap = kind < 0.6 ? 0.2 : kind < 0.85 ? Math.random() * 10 : 10 + Math.random() * 70
    const saved = new Promise((r) => editor.once("message", r))
    editor.send({ note, line: `editor ${i}.\n`, delay: Math.random() * usual * 1.2, gap, parts: kind < 0.6 ? 1 : 4 })
    const start = now()
    let isThere
    let error
    await act(i).then((f) => (isThere = f), (e) => (error = e.message))
    const done = now()
    busy.push(done - start)
    const save = await saved
    await sleep(5)
    const text = read()
    total.attempts++
    if (save.start < done && save.end > start) total.overlapping++
    if (error) total.refused++
    const isLost = !plain(text).includes(base)
    const isEditorLost = isLost || !text.includes(`editor ${i}.\n`)
    if (isLost) total["text gone"]++
    if (isEditorLost) total["line of the editor gone"]++
    if (save.pause > 200) total["pauses of over 200 ms"]++
    if (isEditorLost && save.pause > 200) total["of these after a pause of over 200 ms"]++
    if (isThere && !isThere()) total["line, id or link of Fermate gone"]++
    if (isEditorLost && examples.length < 5) examples.push({ error, gap, pause: save.pause, bytes: text.length, text: text.slice(-60) })
    if (isLost) writeFileSync(note, op === "rename" ? `[[${link}]]\n${base}` : base)
  }
  editor.kill()
  server.kill()
}

if (core === "rust" && !existsSync("target/debug/fermate-server")) throw new Error("not built")
await Promise.all(Array.from({ length: Number(lanes) }, (_, n) => lane(n)))
delete total["review whose card has no id"]
console.log(`== ${core} ${op} ${JSON.stringify(total)}`)
for (const [name, list] of Object.entries({ without: times, with: busy })) {
  const sorted = list.toSorted((a, b) => a - b)
  console.log(`   ${name} the editor: median ${sorted[sorted.length >> 1].toFixed(1)} ms, slowest ${sorted.at(-1).toFixed(1)} ms`)
}
for (const e of examples) console.log(`   ${JSON.stringify(e)}`)
process.exit(0)
