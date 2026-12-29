/** Two servers, the command line and a program outside in one folder. node servers.mjs <tree> <kind a> <kind b> <seconds> [kill] */
import { spawn } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { allFiles, allText, missing, node, reviews, say, serve, sleep, stop, vaultWith } from "./common.mjs"

const [tree, kindA, kindB, seconds, kill] = process.argv.slice(2)
const label = basename(resolve(tree))
const files = {}
for (let i = 0; i < 12; i++) files[`Bio/Note ${i}.md`] = `# Note ${i}\n\n${Array.from({ length: 40 }, (_, k) => `- q${i}x${k} >> answer [[Note ${(i + 1) % 12}]]\n`).join("")}`
files["Bio/course.md"] = "---\ntitle: Bio\n---\n"
const dir = vaultWith(files)
const plan = vaultWith(Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`i${i}.md`, `- imported ${i}\n`])))
const log = `${dir}.log`
writeFileSync(log, "")
let [a, b] = [await serve(kindA, tree, dir), await serve(kindB, tree, dir)]
const outside = node("outside.mjs", ["append", dir, log, 30])
const other = node("outside.mjs", ["append", dir, log, 30])
await Promise.all([outside.says("running"), other.says("running")])

const end = performance.now() + Number(seconds) * 1000
const any = (list) => list[Math.floor(Math.random() * list.length)]
const [lines, graded, undone] = [[], new Map(), new Set()]
const statuses = {}
const bad = {}
let slowestRead = 0
let slowestWrite = 0
let n = 0
const ask = async (s, method, path, body) => {
  try {
    const r = await s().ask(method, path, body)
    const what = `${method} ${path.split("?")[0]} ${r.status}`
    statuses[what] = (statuses[what] ?? 0) + 1
    if (r.status >= 500) bad[JSON.stringify(r.data).replace(/\d+/g, "N").slice(0, 160)] = what
    if (method === "GET") slowestRead = Math.max(slowestRead, r.ms)
    else slowestWrite = Math.max(slowestWrite, r.ms)
    return r
  } catch {
    // It was killed, so nothing is confirmed.
    await sleep(100)
    return { status: 0, data: {} }
  }
}
const loop = async (run) => {
  while (performance.now() < end) {
    await run()
    await sleep(Math.random() * 40)
  }
}
const servers = [() => a, () => b]
const note = async (s) => any(((await ask(s, "GET", "/api/files")).data ?? []).filter?.((f) => f.kind === "note" && !f.path.startsWith("In") && !f.path.endsWith("course.md")) ?? [])?.path
const work = servers.flatMap((s, at) => [
  loop(async () => {
    const path = await note(s)
    const line = `- line ${++n}`
    if (path && (await ask(s, "POST", "/api/append", { path, markdown: line })).status === 200) lines.push(line)
  }),
  loop(async () => {
    const path = await note(s)
    if (!path) return
    const { status, data } = await ask(s, "GET", `/api/file?path=${encodeURIComponent(path)}`)
    const line = `- line ${++n}`
    if (status === 200 && (await ask(s, "PUT", "/api/file", { path, content: `${data.content}${line}\n`, baseHash: data.hash })).status === 200) lines.push(line)
  }),
  loop(async () => {
    const { data } = await ask(s, "GET", "/api/due?limit=60")
    const card = Array.isArray(data) && any(data)
    if (!card) return
    const id = `answer${++n}`
    const r = await ask(s, "POST", "/api/grade", { key: card.key, rating: 1 + (n % 4), id, reps: card.reps })
    if (r.status !== 200) return
    graded.set(id, r.data.key)
    if (Math.random() < 0.3 && (await ask(s, "POST", "/api/undo", { id })).data.card) undone.add(id)
  }),
  loop(async () => {
    const path = await note(s)
    if (!path) return
    const name = `Bio/${at ? "B" : "A"}${++n}.md`
    if (Math.random() < 0.7) return ask(s, "POST", "/api/rename", { from: path, to: name })
    const line = `- line ${n}`
    const made = await ask(s, "POST", "/api/file", { path: name, content: `${line}\n` })
    if (made.status !== 200) return
    lines.push(line)
    await sleep(100)
    await ask(s, "DELETE", `/api/file?path=${encodeURIComponent(name)}`)
  }),
])
const cli = (async () => {
  await sleep(seconds * 300)
  const p = spawn(process.execPath, ["--import", "tsx", "packages/cli/src/main.ts", "import", "markdown", plan, "--apply", "--vault", dir], { cwd: resolve(tree), stdio: ["ignore", "ignore", "inherit"] })
  return new Promise((r) => p.once("close", r))
})()
const killer = (async () => {
  while (kill && performance.now() < end - 8000) {
    await sleep(4000 + Math.random() * 3000)
    await stop(b, "SIGKILL")
    b = await serve(kindB, tree, dir)
  }
})()
await Promise.all([...work, killer])
const imported = await cli
for (const p of [outside, other]) p.stdin.write("stop")
await Promise.all([outside.done, other.done])
await sleep(4000)

const out = readFileSync(log, "utf8").split("\n").filter(Boolean)
const text = allText(dir)
const entries = reviews(dir)
const count = (id) => entries.filter((e) => e.id === id).length
const undos = new Set(entries.flatMap((e) => (e.undo ? [e.undo] : [])))
say(`${label} ${kindA}+${kindB}${kill ? " with kills" : ""}`)
say("statuses", statuses)
say("errors", bad)
say(`slowest read ${slowestRead} ms, slowest write ${slowestWrite} ms`)
say(`RESULT outside ${out.length} lines, lost`, missing(dir, out).length)
say(`RESULT servers ${lines.length} lines, lost`, missing(dir, lines).length)
say(`RESULT reviews ${graded.size}, not in the log ${[...graded.keys()].filter((id) => !count(id)).length}, twice ${[...graded.keys()].filter((id) => count(id) > 1).length}, undos lost ${[...undone].filter((id) => !undos.has(id)).length} of ${undone.size}`)
const lostIds = [...new Set(graded.values())].filter((key) => !text.includes(`^${key.split(":")[0]}`))
say(`RESULT cards with reviews whose id is in no note: ${lostIds.length} of ${new Set(graded.values()).size}`)
say(`RESULT import ended ${imported}, files ${Array.from({ length: 150 }, (_, i) => i).filter((i) => text.includes(`- imported ${i}\n`)).length} of 150`)
const disk = allFiles(dir).filter((p) => !p.startsWith(".")).sort()
say(`leftovers`, allFiles(dir).filter((p) => p.endsWith(".tmp")).length)
for (const s of [a, b]) {
  const seen = (await s.ask("GET", "/api/files")).data.map((f) => f.path).sort()
  const stats = (await s.ask("GET", "/api/stats")).data
  say(`RESULT ${s.kind} alive ${!s.exit}, index as on the disk ${JSON.stringify(seen) === JSON.stringify(disk)} (${seen.length}/${disk.length}), queue ${stats.queue}, new ${stats.newToday}`)
  say("log", s.log.split("\n").slice(0, 12).join("\n"))
  await stop(s)
}
say("exists", existsSync(dir))
process.exit(0)
