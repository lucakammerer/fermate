// How long one request keeps every other visitor of the demo waiting.
import { spawn } from "node:child_process"
import { setTimeout as sleep } from "node:timers/promises"

const port = 4848
const base = `http://127.0.0.1:${port}`
const server = spawn(process.execPath, ["--max-old-space-size=400", "packages/cli/dist/fermate.js", "serve", "--port", String(port)], { env: { ...process.env, FERMATE_DEMO: "1" }, stdio: ["ignore", "ignore", "inherit"] })
while (!(await fetch(`${base}/api/health`).catch(() => null))) await sleep(50)
let from = 0
/** Another address each time, as this is not about the limit of one. */
const ask = (path, init = {}) => fetch(base + path, { ...init, headers: { "x-forwarded-for": `198.51.${(from >> 8) & 255}.${from++ & 255}`, ...init.headers } })
let worst = 0
let stop = false
const pulse = (async () => {
  while (!stop) {
    const start = performance.now()
    await (await fetch(`${base}/api/health`)).text()
    worst = Math.max(worst, performance.now() - start)
    await sleep(3)
  }
})()
const rows = []
const timed = async (name, job) => {
  await sleep(60)
  worst = 0
  const start = performance.now()
  const res = await job()
  const body = await res.arrayBuffer()
  const took = performance.now() - start
  await sleep(60)
  rows.push([Math.round(worst), Math.round(took), res.status, body.byteLength, name])
  return Buffer.from(body)
}
const visit = async () => {
  const cookie = /^fermate_demo=[^;]+/.exec((await ask("/demo/")).headers.get("set-cookie"))[0]
  return (method, path, body) => ask(`/demo/api/${path}`, { method, headers: { cookie }, body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body) })
}
const q = encodeURIComponent
const reads = (paths) => ["files", "due", "stats", "plan", "tags", "aliases", "cards", "tag?tag=a", "tag?tag=example", ...["a", "e a", "e* a* i*", "zzz", "der die das und", Array.from({ length: 60 }, (_, i) => "abcdefghijklmnopqrstuvwxyz"[i % 26]).join(" ")].map((s) => `search?limit=100&q=${q(s)}`), ...paths.flatMap((p) => ["file", "backlinks", "unlinked", "cards", "due"].map((r) => `${r}?path=${q(p)}`)), "resolve?target=a&from=Inbox.md", "preview?target=Inbox"]

await timed("page of the app", () => ask("/demo/"))
const a = await visit()
await timed("first change, makes the copy", () => a("PUT", "file", { path: "Mine.md", content: "a\n" }))
await timed("second change", () => a("PUT", "file", { path: "Mine.md", content: "b\n" }))
{
  const many = await Promise.all(Array.from({ length: 10 }, visit))
  await timed("ten visitors make a copy at once", async () => (await Promise.all(many.map((v) => v("PUT", "file", { path: "Mine.md", content: "a\n" }))))[0])
}
for (const url of reads(["Inbox.md"])) await timed(`sample: ${url}`.slice(0, 90), () => a("GET", url))

const words = "der die das und eine Matrix Vektor Raum Kern Bild lineare Abbildung ist hat von mit"
const fill = (line, size = 49_000) => {
  let s = ""
  for (let i = 0; s.length + 100 < size; i++) s += line(i)
  return s
}
const notes = {
  "plain words": fill((i) => `${words} ${i}\n\n`),
  "one long line": fill((i) => `${words} ${i} `),
  cards: Array.from({ length: 900 }, (_, i) => `- question ${i} >> answer ${i}\n`).join(""),
  "cards below a deep list": fill((i) => `${" ".repeat((i % 40) * 2)}- item ${i} >> x\n`, 25_000),
  links: "[[a]] ".repeat(740),
  "links in lines": "- [[Inbox]] a\n".repeat(740),
  clozes: `${Array.from({ length: 100 }, (_, i) => `{{w${i}}} and`).join(" ")}\n`,
  "many clozes": Array.from({ length: 60 }, (_, k) => `- ${Array.from({ length: 12 }, (_, i) => `{{w${k} ${i}}} and`).join(" ")}\n`).join(""),
  tags: fill((i) => `#t${i} `),
  headings: fill((i) => `# h${i}\n`),
  formulas: fill((i) => `$x_${i}$ and \`c${i}\` `),
  "titles of others": fill(() => "Inbox and Vektorräume and Caches and Pipelining and course and Eigenwerte "),
  "one letter": "a ".repeat(24_500),
  quotes: fill((i) => `${"> ".repeat(40)}x ${i}\n`),
}
for (const [name, content] of Object.entries(notes)) {
  const v = await visit()
  await v("PUT", "file", { path: "Mine.md", content: "a\n" })
  await timed(`save: ${name} (${content.length})`, () => v("PUT", "file", { path: "Big.md", content }))
  await timed(`save again: ${name}`, () => v("PUT", "file", { path: "Big.md", content: `${content}x\n` }))
  for (const url of ["file", "backlinks", "unlinked", "cards", "due"]) await timed(`${url}: ${name}`, () => v("GET", `${url}?path=Big.md`))
  await timed(`rename: ${name}`, () => v("POST", "rename", { from: "Big.md", to: "Bigger.md" }))
}

// Every sign in long rows, as a visitor could try.
{
  const v = await visit()
  await v("PUT", "file", { path: "Mine.md", content: "a\n" })
  const signs = [..."!\"#$%&'*+,-./:;=?@\\^_`|~", "**", "__", "``", "$$", "~~", "==", ">>", "((", "[[", "{{", "](", "![", "<b>", "</", "&a", "^g-", "- ", "1. ", "| ", "---", "- a >> "]
  for (const sign of signs) {
    for (const [way, unit] of [["row", sign], ["words", `${sign}a `], ["lines", `${sign}a\n`], ["cards", `- ${sign}a >> b\n`]]) {
      const size = /[[\](){}<>]/.test(unit) ? Math.min(49_000, Math.floor(2900 / unit.replace(/[^[\](){}<>]/g, "").length) * unit.length) : 49_000
      await timed(`row of signs: ${JSON.stringify(sign)} ${way}`, () => v("PUT", "file", { path: "Mine.md", content: unit.repeat(Math.floor(size / unit.length)) }))
      await timed(`unlinked: ${JSON.stringify(sign)} ${way}`, () => v("GET", "unlinked?path=Mine.md"))
    }
  }
}

// Many at once, as one visitor may have 60 open.
{
  const v = await visit()
  await v("PUT", "file", { path: "Mine.md", content: "a\n" })
  await timed("50 saves of a visitor at once", async () => (await Promise.all(Array.from({ length: 50 }, (_, i) => v("PUT", "file", { path: "Mine.md", content: `${notes.headings}${i}\n` }))))[49])
  await timed("50 reads of a visitor at once", async () => (await Promise.all(Array.from({ length: 50 }, () => v("GET", "cards"))))[49])
  const one = await visit()
  await timed("50 reads of the sample at once", async () => (await Promise.all(Array.from({ length: 50 }, () => one("GET", "search?limit=100&q=a"))))[49])
  const many = await Promise.all(Array.from({ length: 50 }, visit))
  await timed("50 visitors make a copy at once", async () => (await Promise.all(many.map((v) => v("PUT", "file", { path: "Mine.md", content: "a\n" }))))[49])
}

// A copy that is as full as the limits allow.
const full = await visit()
let saved = 0
for (let i = 0; i < 12; i++) if ((await full("PUT", "file", { path: `Full ${i}.md`, content: Array.from({ length: 75 }, (_, k) => `- question ${i} ${k} ${words} >> answer ${words} ${words} [[Inbox]] Inbox #a\n`).join("") + fill((k) => `- ${words} Inbox ${k}\n`, 12_000) })).status === 200) saved++
const cards = await (await full("GET", "cards")).json()
console.log(`PROBE --- full copy: ${saved} notes, ${cards.length} cards`)
await timed("full: first grade", () => full("POST", "grade", { key: cards.at(-1).key, rating: 3 }))
await timed("full: second grade", () => full("POST", "grade", { key: cards.at(-2).key, rating: 3 }))
for (let i = 0; i < 1500; i++) await full("POST", "grade", { key: cards[i % 20].key, rating: 1 + (i % 4) })
await timed("full: a grade after 1500", () => full("POST", "grade", { key: cards.at(-3).key, rating: 3 }))
await timed("full: undo", () => full("POST", "undo", {}))
await timed("full: late grade", () => full("POST", "grade", { key: cards.at(-4).key, rating: 3, ago: 86_400_000 }))
for (const url of reads(["Inbox.md", "Full 1.md"])) await timed(`full: ${url}`.slice(0, 90), () => full("GET", url))
await timed("full: save", () => full("PUT", "file", { path: "Full 1.md", content: "- a >> b\n" }))
await timed("full: rename Inbox, which all link to", () => full("POST", "rename", { from: "Inbox.md", to: "Inbox new.md" }))
await timed("full: rename back", () => full("POST", "rename", { from: "Inbox new.md", to: "Inbox.md" }))
const [course] = await (await full("GET", "courses")).json()
await timed("full: course", () => full("PATCH", "courses", { path: course.path, retention: 0.95 }))
await timed("full: upload 1 MB", () => full("POST", "upload?name=a.pdf", new Uint8Array(1_000_000)))
await timed("full: page", () => full("GET", "../"))
// Twenty others push its database out, and it is opened again.
for (let i = 0; i < 21; i++) await (await visit())("PUT", "file", { path: "Mine.md", content: "a\n" })
await timed("full: opened again", () => full("GET", "files"))
stop = true
await pulse
console.log(`PROBE ${"others wait".padStart(12)} ${"took".padStart(6)} status  bytes  request`)
for (const [w, t, s, b, name] of rows.sort((x, y) => y[0] - x[0]).slice(0, 40)) console.log(`PROBE ${String(w).padStart(9)} ms ${String(t).padStart(6)} ${String(s).padStart(6)} ${String(b).padStart(8)}  ${name}`)
server.kill()
process.exit()
