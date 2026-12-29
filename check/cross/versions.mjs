/** Two versions of the server on one vault. Usage: versions.mjs <old folder> <new folder> [server of the new version in Rust] */
import { spawn, spawnSync } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const [OLD, NEW, RUST] = process.argv.slice(2).map((p) => resolve(p))
const cli = (dir) => join(dir, "packages/cli/dist/fermate.js")
let port = 5100
async function serve(which, vault) {
  const p = ++port
  const env = { ...process.env, FERMATE_VAULT: vault, PORT: String(p), FERMATE_WEB_DIR: join(NEW, "apps/web/dist") }
  const child = which === "rust" ? spawn(RUST, [], { env, stdio: "inherit" }) : spawn("node", [cli(which === "old" ? OLD : NEW), "serve", "-v", vault, "-p", String(p)], { env, stdio: ["ignore", "ignore", "inherit"] })
  const url = `http://127.0.0.1:${p}/api/`
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${url}health`)).ok) break
    } catch {}
    if (i > 100) throw new Error(`${which} does not start`)
    await sleep(100)
  }
  const api = async (path, body) => {
    const r = await fetch(url + path, body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    const text = await r.text()
    return { status: r.status, body: text && JSON.parse(text) }
  }
  return {
    cards: async () => (await api("cards")).body,
    due: async () => (await api("due?limit=500")).body,
    grade: (c, rating = 3) => api("grade", { key: c.key, rating, ms: 5, id: `r${Math.random().toString(36).slice(2, 14).padEnd(11, "0")}`, reps: c.reps ?? 0 }),
    undo: (id) => api("undo", id ? { id } : {}),
    stop: () => new Promise((done) => (child.once("exit", done), child.kill("SIGTERM"))),
  }
}
const vault = (files) => {
  const dir = mkdtempSync(join(tmpdir(), "zz-versions-"))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return dir
}
const log = (dir) => !existsSync(join(dir, ".fermate/reviews.jsonl")) ? [] : readFileSync(join(dir, ".fermate/reviews.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
const sight = (c) => `${c.path}: ${c.context} | ${c.front} => ${c.back.replace(/\n/g, "/")}`

const NOTES = {
  "Dup.md": "# Dup\n\n- a >> b\n- a >> b\n\n## One\n\n- a >> b\n- {{x}} and {{y}}\n- f <> g\n\n## Two\n\n- a >> b\n- {{x}} and {{y}}\n- list >>>\n  - 1\n- list >>>\n  - 2\n",
  "Plain.md": "- q1 >> a1\n- q2 :: a2\n\n### h >> i\n",
  "Crlf.md": "- c1 >> d1\r\n- c1 >> d1\r\n",
}
async function upgrade(from, to) {
  const dir = vault(NOTES)
  let s = await serve(from, dir)
  const shown = await s.due()
  const graded = new Map()
  for (const c of shown.filter((_, i) => i % 3 !== 2)) {
    const r = await s.grade(c)
    if (r.status !== 200) console.log(`   ${from} refuses ${r.status} ${sight(c)}`)
    else graded.set(r.body.key, sight(c))
  }
  const stale = shown.filter((_, i) => i % 3 === 2)
  await s.stop()
  s = await serve(to, dir)
  const cards = new Map((await s.cards()).map((c) => [c.key, c]))
  const due = new Map((await s.due()).map((c) => [c.key, c]))
  let ok = 0
  for (const [key, was] of graded) {
    const now = cards.get(key)
    if (now && sight(now) === was && (due.get(key)?.reps ?? 1) === 1) ok++
    else console.log(`   PROGRESS LOST OR MOVED ${key}: ${was} -> ${now && sight(now)}, reps ${due.get(key)?.reps}`)
  }
  const before = log(dir).length
  const answers = {}
  for (const c of stale) {
    const r = await s.grade(c)
    const name = r.status === 200 ? (sight(r.body) === sight(c) ? "counted for the same card" : `COUNTED FOR ANOTHER: ${sight(c)} -> ${sight(r.body)}`) : `refused ${r.status}`
    answers[name] = (answers[name] ?? 0) + 1
  }
  const u = await s.undo()
  console.log(`${from} -> ${to}: ${ok} of ${graded.size} reviews are at their cards. Page from before the update: ${JSON.stringify(answers)}, ${log(dir).length - before - 1} lines more. Undo ${u.status} ${JSON.stringify(u.body)}`)
  await s.stop()
  rmSync(dir, { recursive: true, force: true })
}

async function together(first, second) {
  const totals = {}
  const count = (k) => (totals[k] = (totals[k] ?? 0) + 1)
  const examples = []
  for (let round = 0; round < 6; round++) {
    const dir = vault({ "a.md": "- x >> y\n- x >> y\n- u >> v\n" })
    const a = await serve(first, dir)
    const b = await serve(second, dir)
    for (let i = 0; i < 6; i++) {
      writeFileSync(join(dir, `n${i}.md`), `# N${i}\n\n- q${i} >> a\n- q${i} >> a\n- r${i} >> b\n`)
      await sleep(250)
    }
    await sleep(500)
    for (const [name, s] of [[`${first}, running with ${second}`, a], [`${second}, running with ${first}`, b]]) {
      const cards = (await s.cards()).filter((c) => !c.blockId)
      const mine = cards.filter((c) => c.path.startsWith("n") && Number(c.path[1]) % 2 === (s === a ? 0 : 1))
      for (const c of mine) {
        const r = await s.grade(c)
        count(`${name}: ${r.status === 200 ? (sight(r.body) === sight(c) ? "counted" : "COUNTED FOR ANOTHER") : `refused ${r.status}`}`)
      }
    }
    // Only one of them goes on.
    await a.stop()
    await sleep(200)
    for (const again of ["still running", "after a restart"]) {
      const s = again === "still running" ? b : await serve(second, dir)
      for (const c of (await s.due()).filter((c) => !c.blockId)) {
        const r = await s.grade(c)
        count(`${second} alone, ${again}: ${r.status === 200 ? "counted" : `REFUSED ${r.status}`}`)
        if (r.status !== 200 && examples.length < 3) examples.push(`${sight(c)} ${JSON.stringify(r.body).slice(0, 200)}`)
      }
      await s.stop()
    }
    for (const [again, change] of [
      ["after a change of the notes", () => { for (let i = 0; i < 6; i++) appendFileSync(join(dir, `n${i}.md`), "\nmore\n"); appendFileSync(join(dir, "a.md"), "\nmore\n") }],
      ["without the index", () => { for (const f of ["index.db", "index.db-wal", "index.db-shm"]) rmSync(join(dir, ".fermate", f), { force: true }) }],
    ]) {
      change()
      const s = await serve(second, dir)
      for (const c of (await s.due()).filter((c) => !c.blockId)) {
        const r = await s.grade(c)
        count(`${second} alone, ${again}: ${r.status === 200 ? "counted" : `REFUSED ${r.status}`}`)
      }
      await s.stop()
    }
    const cards = parseLog(dir)
    count(`reviews without a card: ${cards}`)
    rmSync(dir, { recursive: true, force: true })
  }
  console.log(`${first} and ${second} together: ${JSON.stringify(totals, null, 1)}\n${examples.join("\n")}`)
}
function parseLog(dir) {
  const notes = ["a.md", ...Array.from({ length: 6 }, (_, i) => `n${i}.md`)].map((f) => readFileSync(join(dir, f), "utf8")).join("\n")
  return log(dir).filter((e) => e.key && !notes.includes(`^${e.key.split(":")[0]}`)).length
}

const news = RUST ? ["new", "rust"] : ["new"]
console.log("##### one after the other")
for (const n of news) await upgrade("old", n)
for (const n of news) await upgrade(n, "old")
if (RUST) (await upgrade("new", "rust"), await upgrade("rust", "new"))
console.log("##### at the same time")
for (const n of news) (await together("old", n), await together(n, "old"))
if (RUST) (await together("new", "rust"), await together("rust", "new"))

console.log("##### an import with the old version, again with the new one")
const { apkg } = await import("./make.mjs")
const importWith = (dir, v, kind, file) => {
  const r = spawnSync("node", [cli(dir), "import", kind, file, "--apply", "-v", v], { encoding: "utf8" })
  return (r.stdout + r.stderr).trim().replace(/^/gm, "   ")
}
const again = async (name, kind, make) => {
  const dir = vault({ "x.md": "x\n" })
  const file = make(mkdtempSync(join(tmpdir(), "zz-export-")))
  console.log(`--- ${name}, old version\n${importWith(OLD, dir, kind, file)}`)
  const list = async (which) => {
    const s = await serve(which, dir)
    const due = new Map((await s.due()).map((c) => [c.key, c.reps]))
    const cards = await s.cards()
    const counts = {}
    for (const e of log(dir)) if (e.key) counts[e.key] = (counts[e.key] ?? 0) + 1
    for (const c of cards) console.log(`   ${c.path} | ${c.key} | ${c.front} => ${c.back} | reviews ${counts[c.key] ?? 0}, due ${due.has(c.key)}`)
    const gone = Object.keys(counts).filter((k) => !cards.some((c) => c.key === k))
    if (gone.length) console.log(`   reviews of cards that are gone: ${gone.join(", ")}`)
    await s.stop()
  }
  await list("old")
  console.log(`--- ${name}, again with the new version\n${importWith(NEW, dir, kind, file)}`)
  await list("new")
  console.log(`--- ${name}, a third time\n${importWith(NEW, dir, kind, file)}`)
  return dir
}
await again("apkg", "apkg", (d) => {
  writeFileSync(join(d, "a.apkg"), apkg())
  return join(d, "a.apkg")
})
await again("logseq", "logseq", (d) => {
  mkdirSync(join(d, "pages"))
  writeFileSync(join(d, "pages/Cell.md"), "- wall #card\n  id:: 11111111-1111-4111-8111-111111111111\n\t- outside\n- plain #card\n\t- x\n- [[Other]]\n")
  writeFileSync(join(d, "pages/Other.md"), "- y\n")
  return d
})
