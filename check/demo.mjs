// How long another visitor waits while one sends many requests, and whether order and refusals hold: node check/demo.mjs <ref>
import { spawn } from "node:child_process"
import { setTimeout as sleep } from "node:timers/promises"
const ref = process.argv[2]
const say = (text) => console.log(`RESULT ${ref} ${text}`)
const port = 4848
const base = `http://127.0.0.1:${port}`
const server = spawn(process.execPath, ["--max-old-space-size=400", "packages/cli/dist/fermate.js", "serve", "--port", String(port)], { env: { ...process.env, FERMATE_DEMO: "1" }, stdio: ["ignore", "ignore", "inherit"] })
while (!(await fetch(`${base}/api/health`).catch(() => null))) await sleep(50)
const visitor = async (n) => {
  const from = { "x-forwarded-for": `198.51.100.${n}` }
  const cookie = /^fermate_demo=[^;]+/.exec((await fetch(`${base}/demo/`, { headers: from })).headers.get("set-cookie"))[0]
  return (method, path, body) => fetch(`${base}/demo/api/${path}`, { method, headers: { cookie, ...from }, body: body && JSON.stringify(body) })
}
let n = 1
const words = Array.from({ length: 700 }, (_, i) => `der die das und eine Matrix Vektor Raum Kern Bild ${i}\n\n`).join("")
const floods = {
  "nobody": () => [],
  "60 reads of the sample (due)": (x) => Array.from({ length: 60 }, () => x("GET", "due")),
  "60 searches of the sample": (x) => Array.from({ length: 60 }, () => x("GET", "search?limit=100&q=e%20a")),
  "60 saves of a large note": (x) => Array.from({ length: 60 }, (_, i) => x("PUT", "file", { path: "Big.md", content: `${words}${i}\n` })),
}
for (const [name, flood] of Object.entries(floods)) {
  const [x, reader, writer] = [await visitor(n++), await visitor(n++), await visitor(n++)]
  await writer("PUT", "file", { path: "Mine.md", content: "a\n" })
  await x("PUT", "file", { path: "Other.md", content: "a\n" })
  const attacker = name.includes("sample") ? await visitor(n++) : x
  const start = performance.now()
  const all = Promise.all(flood(attacker).map(async (r) => (await r).status))
  await sleep(5)
  const wait = async (job) => {
    const at = performance.now()
    const { status } = await job
    return `${Math.round(performance.now() - at)} ms (${status})`
  }
  const waits = await Promise.all([wait(fetch(`${base}/api/health`)), wait(reader("GET", "files")), wait(writer("PUT", "file", { path: "Mine 2.md", content: "b\n" }))])
  const statuses = await all
  const count = Object.entries(Object.groupBy(statuses, String)).map(([s, a]) => `${a.length} x ${s}`)
  say(`${name}: others wait: page ${waits[0]}, read ${waits[1]}, write ${waits[2]}; all after ${Math.round(performance.now() - start)} ms, ${count}`)
}
{
  // Appends of one visitor, sent in order over one connection each, while five others are busy too.
  const all = await Promise.all(Array.from({ length: 6 }, () => visitor(n++)))
  await Promise.all(all.map((v) => v("PUT", "file", { path: "Mine.md", content: "start\n" })))
  const done = await Promise.all(all.map(async (v) => {
    const jobs = []
    for (let i = 0; i < 40; i++) {
      jobs.push(v("POST", "append", { path: "Mine.md", markdown: String(i) }))
      await sleep(2)
    }
    const statuses = (await Promise.all(jobs)).map((r) => r.status)
    const { content } = await (await v("GET", "file?path=Mine.md")).json()
    const got = content.trim().split("\n").slice(1).map(Number)
    return { ok: statuses.filter((s) => s === 200).length, lines: got.length, inOrder: got.every((x, i) => !i || x > got[i - 1]) }
  }))
  say(`40 appends each of 6 visitors: ${JSON.stringify(done)}`)
}
{
  // Too much work: every request gets an answer, and others go on.
  const [x, y] = [await visitor(n++), await visitor(n++)]
  const seen = {}
  for (let i = 0; i < 60; i++) for (const r of await Promise.all(Array.from({ length: 50 }, () => x("GET", "due")))) seen[r.status] = (seen[r.status] ?? 0) + 1
  const at = performance.now()
  const { status } = await y("GET", "files")
  say(`3000 requests of one visitor: ${JSON.stringify(seen)}, then another one: ${status} after ${Math.round(performance.now() - at)} ms`)
}
server.kill()
process.exit()
