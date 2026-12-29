import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { type AddressInfo, connect } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { inspect } from "node:util"
import type { Course, DueCard, FileInfo } from "@fermate/core"
import { Vault } from "@fermate/core/node"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { LIMITS, createDemo, startDemo } from "./demo"

const MINUTE = 60_000
const HOST = "https://fermate.example"
let root: string
let dir: string
let demo: Awaited<ReturnType<typeof createDemo>>
let options: { webDir: string; source: string; dir: string }

/** As the proxy asks for a visitor. */
const ask = async (path: string, init: RequestInit = {}, from = "203.0.113.7") =>
  demo.app.request(`http://fermate.example${path}`, { ...init, headers: { "x-forwarded-for": from, "x-forwarded-proto": "https", ...(init.headers as Record<string, string>) } })
const cookieOf = (page: Response) => /^fermate_demo=([^;]+)/.exec(page.headers.get("set-cookie") ?? "")?.[1]

type Visitor = Awaited<ReturnType<typeof visit>>
/** Someone who opens the app. */
async function visit(from?: string, base = "/demo") {
  const id = cookieOf(await ask(`${base}/`, {}, from))!
  const headers = { cookie: `fermate_demo=${id}` }
  const api = (method: string, path: string, body?: unknown) =>
    ask(`${base}/api/${path}`, { method, headers, body: body === undefined || body instanceof Uint8Array ? (body as RequestInit["body"]) : JSON.stringify(body) }, from)
  return {
    id,
    page: (path = "") => ask(`${base}/${path}`, { headers }, from),
    api,
    status: async (method: string, path: string, body?: unknown) => (await api(method, path, body)).status,
    read: async (path: string) => (await (await api("GET", `file?path=${encodeURIComponent(path)}`)).json()) as { content: string; error?: string },
    write: (path: string, content: string) => api("PUT", "file", { path, content }),
    upload: async (name: string, content: Uint8Array) => (await (await api("POST", `upload?name=${encodeURIComponent(name)}`, content)).json()) as { path: string; error?: string },
    files: async () => ((await (await api("GET", "files")).json()) as FileInfo[]).map((f) => f.path),
  }
}
const copies = () => readdirSync(dir).filter((name) => name.startsWith("copy-"))
const passed = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "fermate-demo-test-"))
  dir = join(root, "run")
  for (const [path, text] of Object.entries({
    "web/index.html": '<html data-base="/"><script src="/assets/app-1.js"></script><body></body>',
    "web/assets/app-1.js": "app()",
    "web/site/index.html": "website",
    "web/site/datenschutz.html": "privacy",
    "web/site/head.js": "theme()",
    "web/site/assets/main-1.js": "site()",
    "web/sw.js": "sw()",
    "web/site/en.html": "website in English",
    "web/site/sitemap.xml": "<urlset/>",
    "notes/de/Bio/course.md": "# Bio\n",
    "notes/de/Bio/Cell.md": "- Nucleus >> DNA\n- Ribosome >> [[Inbox]]\n",
    "notes/de/Inbox.md": "- a\n",
    "notes/en/Chemistry/course.md": "# Chemistry\n",
    "notes/en/Tasks.md": "- b >> c\n",
    "run/copy-left/Private.md": "from the run before",
  })) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
    // Nobody can still be writing it.
    utimesSync(join(root, path), 1_700_000_000, 1_700_000_000)
  }
  vi.useFakeTimers({ now: new Date("2026-12-28T12:00:00Z"), toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] })
  options = { webDir: join(root, "web"), source: join(root, "notes"), dir }
  demo = await createDemo(options)
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await demo.close()
  rmSync(root, { recursive: true, force: true })
})

it("has the website on / and the app on /demo/, which is not for search engines", async () => {
  for (const [path, text] of [["/", "website"], ["/en", "website in English"], ["/datenschutz", "privacy"], ["/head.js", "theme()"]]) {
    const page = await ask(path)
    expect([await page.text(), page.headers.get("content-security-policy"), page.headers.get("set-cookie"), page.headers.get("x-robots-tag")]).toEqual([text, "default-src 'self'", null, null])
  }
  expect((await ask("/sitemap.xml")).headers.get("content-type")).toBe("application/xml")
  expect((await ask("/demo")).headers.get("location")).toBe("/demo/")
  const page = await ask("/demo/note/Inbox.md")
  expect(page.headers.get("x-robots-tag")).toBe("noindex")
  expect(page.headers.get("x-frame-options")).toBe("SAMEORIGIN")
  expect(page.headers.get("cache-control")).toBe("private, no-cache")
  expect(page.headers.get("set-cookie")).toMatch(/^fermate_demo=[\w.-]{60,}; Max-Age=43200; Path=\/demo; HttpOnly; Secure; SameSite=Lax$/)
  const html = await page.text()
  expect(html).toMatch(/^<html data-demo="de" data-base="\/demo\/"><script src="\/demo\/assets\/app-1.js">/)
  expect(html).toContain('"/api/file?path=Inbox.md":{"content":"- a\\n"')
  expect((await demo.app.request("http://localhost/demo/")).headers.get("set-cookie")).not.toContain("Secure")
  expect(await (await ask("/demo/assets/app-1.js")).text()).toBe("app()")
  // Cloudflare keeps scripts and pictures and tells browsers to do so too, unless they are private.
  for (const path of ["/", "/en", "/head.js", "/demo/", "/demo/sw.js", "/demo/assets/gone.js"]) expect((await ask(path)).headers.get("cache-control"), path).toBe("private, no-cache")
  for (const path of ["/assets/main-1.js", "/demo/assets/app-1.js"]) expect((await ask(path)).headers.get("cache-control"), path).toBe("public, max-age=31536000, immutable")
  for (const path of ["/index.html", "/api/files", "/assets/app-1.js", "/note/Inbox.md", "/site/index.html"]) expect((await ask(path)).status, path).toBe(404)
})

it("has the notes of each language at an address of its own", async () => {
  // Nobody has asked for the others yet, so they take no memory.
  expect(readdirSync(dir)).toEqual(["sample-2026-12-28-de"])
  const page = await ask("/en/demo/note/Tasks.md")
  expect([page.headers.get("set-cookie"), page.headers.get("x-robots-tag")]).toEqual([expect.stringMatching(/; Path=\/en\/demo; /), "noindex"])
  expect(await page.text()).toMatch(/^<html data-demo="en" data-base="\/en\/demo\/"><script src="\/en\/demo\/assets\/app-1.js">[^]*"\/api\/file\?path=Tasks.md":\{"content":"- b >> c /)
  const [german, english] = [await visit(), await visit(undefined, "/en/demo")]
  expect([await german.files(), await english.files()]).toEqual([["Bio/Cell.md", "Bio/course.md", "Inbox.md"], ["Chemistry/course.md", "Tasks.md"]])
  await english.write("Mine.md", "a\n")
  expect([await german.files(), await english.files()]).toEqual([["Bio/Cell.md", "Bio/course.md", "Inbox.md"], ["Chemistry/course.md", "Mine.md", "Tasks.md"]])
  expect(await english.status("POST", "upload?name=a.pdf", new Uint8Array(2_000_000))).toBe(200)
})

it("makes a copy with the first change and not for looking", async () => {
  const a = await visit()
  await a.page("note/Inbox.md")
  expect(await a.files()).toContain("Inbox.md")
  expect((await a.api("GET", "events")).status).toBe(200)
  expect(copies()).toEqual([])
  // As a page does that sends several calls at once.
  const answers = await Promise.all([a.write("Inbox.md", "mine\n"), a.write("New.md", "new\n"), a.api("POST", "daily"), a.read("Inbox.md")])
  expect(answers.slice(0, 3).map((r) => (r as Response).status)).toEqual([200, 200, 200])
  expect(copies()).toHaveLength(1)
  expect(await a.files()).toEqual(expect.arrayContaining(["New.md", "Daily/2026-12-28.md"]))
  // The page has the same id and shows the copy.
  const page = await a.page("note/Inbox.md")
  expect([page.headers.get("set-cookie"), (await page.text()).includes('"content":"mine\\n"')]).toEqual([null, true])
})

it("keeps the copies of two visitors apart on every route", async () => {
  const [a, b] = [await visit(), await visit()]
  await a.write("Secret.md", "- Codeword >> tulip #hidden\n[[Inbox]]\n")
  const { path: file } = await a.upload("secret.pdf", Buffer.from("tulip"))
  const { events } = await follow(b)
  const reads = ["files", "tags", "cards", "due", "stats", "courses", "plan", "aliases", "templates", "search?q=codeword", "search?q=tulip", "tag?tag=hidden"]
  const about = ["file", "raw", "backlinks", "cards", "due", "unlinked"].flatMap((r) => ["Secret.md", file, "Inbox.md"].map((p) => `${r}?path=${p}`))
  const links = ["embed", "preview", "resolve"].flatMap((r) => ["Secret", "secret.pdf"].map((t) => `${r}?target=${t}`))
  const looksFor = async () => {
    for (const path of [...reads, ...about, ...links]) {
      const answer = await (await b.api("GET", path)).text()
      expect(answer, path).not.toMatch(/tulip|"path":"(Secret|Attachments)|hidden/)
    }
    expect(await (await b.page("note/Secret.md")).text()).not.toContain("tulip")
  }
  // First with the shared notes, then with a copy of their own.
  await looksFor()
  await b.write("Mine.md", "b\n")
  await looksFor()
  for (const [method, path, body] of [
    ["DELETE", "file?path=Secret.md"],
    ["POST", "rename", { from: "Secret.md", to: "Stolen.md" }],
    ["POST", "append", { path: "Secret.md", markdown: "lost" }],
    ["PUT", "file", { path: "Secret.md", content: "lost" }],
    ["POST", "undo"],
  ] as const)
    await b.api(method, path, body)
  expect((await a.read("Secret.md")).content).toContain("tulip")
  expect(await a.files()).toEqual(expect.arrayContaining(["Secret.md", file]))
  expect((await a.read("Mine.md")).error).toContain("Not found")
  await a.write("Secret.md", "again\n")
  expect(events().map((e) => e.path)).not.toContain("Inbox.md")
  expect(events().filter((e) => e.path === "Secret.md")).toHaveLength(2)
  expect(copies()).toHaveLength(2)
})

/** What a visitor hears of changes. */
async function follow(visitor: Visitor) {
  const reader = (await visitor.api("GET", "events")).body!.pipeThrough(new TextDecoderStream()).getReader()
  let text = ""
  let ended = false
  const read = async (): Promise<void> => {
    const { done, value } = await reader.read()
    if (done) return void (ended = true)
    text += value
    return read()
  }
  void read()
  return { events: () => text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)) as { type: string; path?: string }), isEnded: () => ended, stop: () => reader.cancel() }
}

it("gives nothing for a cookie that is not from here", async () => {
  const a = await visit()
  await a.write("Secret.md", "tulip\n")
  const [random, time, mac] = a.id.split(".")
  const other = await createDemo({ ...options, dir: join(root, "other") })
  const foreign = cookieOf(await other.app.request("http://localhost/demo/"))!
  await other.close()
  const ids = ["", "x", ".", "..", "../../notes", `${random}.${time}`, `${random}.${time}.`, `${random}.${(Date.now() + 1e9).toString(36)}.${mac}`, `${random}x.${time}.${mac}`, `${a.id}x`, a.id.toUpperCase(), foreign, copies()[0]]
  for (const id of ids) {
    for (const [method, path] of [["GET", "files"], ["GET", "events"], ["GET", "raw?path=Secret.md"], ["PUT", "file"], ["POST", "daily"]]) {
      const answer = await ask(`/demo/api/${path}`, { method, headers: { cookie: `fermate_demo=${id}` }, body: method === "PUT" ? "{}" : undefined })
      expect([answer.status, await answer.text()], `${method} ${path} ${id}`).toEqual([410, '{"error":"demo_over"}'])
    }
    // The page works all the same, with a new id.
    const page = await ask("/demo/note/Secret.md", { headers: { cookie: `fermate_demo=${id}` } })
    expect([cookieOf(page) === undefined, (await page.text()).includes("tulip")], id).toEqual([false, false])
  }
  expect(copies()).toHaveLength(1)
})

it("ends a copy an hour after its first change and leaves nothing of it", async () => {
  const [a, b] = [await visit(), await visit()]
  await passed(50 * MINUTE)
  await a.write("Mine.md", "a\n")
  const heard = await follow(a)
  await passed(59 * MINUTE)
  expect((await a.read("Mine.md")).content).toBe("a\n")
  await passed(MINUTE)
  for (const call of [a.api("GET", "files"), a.api("GET", "events"), a.write("Mine.md", "b\n")]) expect(await (await call).json()).toEqual({ error: "demo_over" })
  await vi.waitFor(() => expect(copies()).toEqual([]))
  expect(heard.events().at(-1)).toEqual({ type: "demo_over" })
  // Loading the page again starts anew.
  const page = await a.page("note/Mine.md")
  expect(cookieOf(page)).toBeTruthy()
  expect(await page.text()).not.toContain('"/api/file?path=Mine.md"')
  // Whoever only looked can still start, but not for ever.
  expect(await b.status("POST", "daily")).toBe(200)
  const late = await visit()
  await passed(LIMITS.start - 30 * MINUTE)
  expect(cookieOf(await late.page())).toBeTruthy()
  await passed(30 * MINUTE)
  expect(await late.status("POST", "daily")).toBe(410)
})

it("deletes what an earlier run left behind and everything when it stops", async () => {
  expect(existsSync(join(dir, "copy-left"))).toBe(false)
  expect(statSync(dir).mode & 0o77).toBe(0)
  await (await visit()).write("Mine.md", "a\n")
  await demo.close()
  expect(existsSync(dir)).toBe(false)
  demo = await createDemo(options)
})

it("gives its port back when it cannot start", async () => {
  const { server, close } = await startDemo({ ...options, dir: join(root, "first"), port: 0 })
  const { port } = server.address() as AddressInfo
  server.close()
  await close()
  await expect(startDemo({ ...options, source: join(root, "nothing"), dir: join(root, "broken"), port })).rejects.toThrow("ENOENT")
  await vi.waitFor(async () => expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow(), 5000)
})

it("leaves the copies of a server alone that has the same port", async () => {
  vi.useRealTimers()
  const { server, close } = await startDemo({ ...options, dir: join(root, "shared"), port: 0 })
  writeFileSync(join(root, "shared/Copy.md"), "a")
  await expect(startDemo({ ...options, dir: join(root, "shared"), port: (server.address() as AddressInfo).port })).rejects.toThrow("EADDRINUSE")
  expect(existsSync(join(root, "shared/Copy.md"))).toBe(true)
  server.close()
  await close()
})

it("has the exams and reviews relative to today in Germany", async () => {
  const exam = async (v: Visitor) => ((await (await v.api("GET", "courses")).json()) as Course[])[0].exam
  const a = await visit()
  expect(await exam(a)).toBe("2027-01-18")
  const due = (await (await a.api("GET", "cards")).json()) as DueCard[]
  expect(due.some((c) => c.reps > 0)).toBe(true)
  // 23:59 in Berlin, and then midnight.
  await passed(10 * 60 * MINUTE + 59 * MINUTE)
  expect(await exam(await visit())).toBe("2027-01-18")
  await passed(MINUTE)
  expect(await exam(await visit())).toBe("2027-01-19")
  await passed(2 * MINUTE)
  await vi.waitFor(() => expect(readdirSync(dir)).toEqual(["sample-2026-12-29-de"]))
})

it("answers for what is off with 404", async () => {
  const a = await visit()
  for (const [method, path] of [["GET", "/api/ai"], ["POST", "/api/ai/cards"], ["POST", "/mcp"], ["POST", "/api/import"], ["POST", "/api/anki"], ["GET", "/api/none"], ["OPTIONS", "/api/files"], ["POST", "/api/files"], ["GET", "/api/files/"], ["GET", "/api//files"]]) {
    const answer = await ask(`/demo${path}`, { method, headers: { cookie: `fermate_demo=${a.id}` } })
    expect(answer.status, `${method} ${path}`).toBe(404)
  }
  expect(copies()).toEqual([])
})

it("shows no way out of the copy and nothing of the server", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  const a = await visit()
  await a.write("Mine.md", "a\n")
  const paths = ["../Inbox.md", "..", "../../../../etc/passwd", "..%2f..%2fetc%2fpasswd", "Bio/../../x", "..\\..\\x", ".fermate/reviews.jsonl", ".fermate/index.db", "Bio/.fermate/x", ".trash/x", "x\0.md", "a".repeat(5000), "Bio", ""]
  for (const path of paths) {
    const query = encodeURIComponent(path)
    const calls = [
      a.api("GET", `file?path=${query}`),
      a.api("GET", `raw?path=${query}`),
      a.api("GET", `embed?target=${query}`),
      a.api("DELETE", `file?path=${path === "Bio" ? "none" : query}`),
      a.api("PUT", "file", { path, content: "x" }),
      a.api("POST", "append", { path, markdown: "x" }),
      a.api("POST", "rename", { from: "Mine.md", to: path.startsWith("Bio") || path === ".." ? "../x" : path }),
      a.api("POST", "rename", { from: path, to: "Got.md" }),
      a.api("POST", "rename-folder", { from: path === "Bio" ? "none" : path, to: "Got" }),
      a.api("POST", "rename-folder", { from: "Bio", to: path === "Bio" ? "../Bio" : path }),
      a.api("PATCH", "courses", { path, exam: null }),
      a.api("POST", "highlight", { pdf: "a.pdf", page: 1, text: "x", note: path }),
    ]
    for (const [i, call] of calls.entries()) {
      const answer = await call
      const text = (await answer.text()).replaceAll(path || "\0", "")
      expect(answer.status, `${i} ${path.slice(0, 40)} ${text.slice(0, 100)}`).toBeGreaterThanOrEqual(400)
      expect(text, `${i} ${path.slice(0, 40)}`).not.toMatch(/fermate-demo-test|copy-|sample-|node_modules|\/etc\/|root:|SQLITE|ENOENT|at /)
    }
  }
  for (const body of ["", "{", "null", "[]", '{"path":7}', '{"path":{"a":1},"content":[]}']) {
    const answer = await ask("/demo/api/file", { method: "PUT", body, headers: { cookie: `fermate_demo=${a.id}` } })
    expect([answer.status >= 400, await answer.text()], body).toEqual([true, expect.not.stringMatching(/fermate-|\/|node:/)])
  }
  // This is a folder of the copy.
  expect((await a.read("/etc/passwd")).error).toBe("Not found: /etc/passwd")
  await a.write("/etc/passwd.md", "x\n")
  expect(await a.files()).toContain("etc/passwd.md")
  const { path } = await a.upload("../../../x\0y/evil.md", Buffer.from("x"))
  expect(path ?? "Attachments/").toMatch(/^Attachments\/[^/]*$/)
  expect(await a.files()).toEqual(expect.arrayContaining(["Bio/Cell.md", "Bio/course.md", "Inbox.md", "Mine.md"]))
  expect([readdirSync(root).sort(), readFileSync(join(root, "notes/de/Inbox.md"), "utf8")]).toEqual([["notes", "run", "web"], "- a\n"])
})

it("runs nothing that was uploaded", async () => {
  const a = await visit()
  const script = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>parent.stolen()</script></svg>')
  for (const [name, type, isShown] of [["a.svg", "image/svg+xml", false], ["a.html", "text/html; charset=utf-8", false], ["a.HTML", "text/html; charset=utf-8", false], ["a.xhtml", "application/octet-stream", false], ["a.js", "application/octet-stream", false], ["a.MJS", "application/octet-stream", false], ["a.png", "image/png", true], ["a.pdf", "application/pdf", true]] as const) {
    const { path } = await a.upload(name, script)
    for (const url of [`raw?path=${path}`, `embed?target=${path}`]) {
      const answer = await a.api("GET", url)
      const { "content-security-policy": policy, "x-content-type-options": sniff, "content-disposition": saved, "content-type": got, "cache-control": cache } = Object.fromEntries(answer.headers)
      expect([got, policy, sniff, saved, cache], url).toEqual([type, "default-src 'none'; style-src 'unsafe-inline'; sandbox", "nosniff", isShown ? undefined : "attachment", "private, no-store"])
      expect(Buffer.from(await answer.arrayBuffer())).toEqual(script)
    }
  }
  // Another ending in the address does not make it an image.
  for (const url of ["embed?target=a.html&path=x.png", "embed?target=a.html%23.png"]) expect((await a.api("GET", url)).headers.get("content-disposition"), url).toBe("attachment")
})

it("does not write what a visitor typed into its log", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  const a = await visit()
  vi.spyOn(Vault.prototype, "create").mockImplementation(async (path) => {
    throw Object.assign(new Error(`ENOSPC: no space left on device, open '${path}'`), { code: "ENOSPC" })
  })
  expect(await a.status("POST", "file", { path: "My diary.md", content: "" })).toBe(500)
  expect(String(log.mock.calls[0])).toMatch(/ENOSPC\n {4}at /)
  expect(log.mock.calls.flat().map((entry) => inspect(entry)).join()).not.toMatch(/diary/)
})

/** Writes in one way until it is refused, and never more than `most` times. */
async function fill(write: (i: number) => Promise<Response>, most: number) {
  for (let i = 0; i < most; i++) {
    const answer = await write(i)
    if (answer.ok) continue
    return [answer.status, ((await answer.json()) as { error: string }).error]
  }
  return "never refused"
}
const sizeOf = (folder: string) => readdirSync(folder, { recursive: true, withFileTypes: true }).reduce((sum, e) => sum + (e.isFile() ? statSync(join(e.parentPath, e.name)).size : 0), 0)

it.each<[string, number, (v: Visitor) => (i: number) => Promise<Response>]>([
  ["uploads", 10, (v) => (i) => v.api("POST", `upload?name=${i}.bin`, new Uint8Array(4_000_000))],
  ["notes", 20, (v) => (i) => v.write(`${i}.md`, "word ".repeat(9_000))],
  ["one note", 20, (v) => (i) => v.api("POST", "append", { path: "Long.md", markdown: `${"word ".repeat(4_000)}${i}\n` })],
  ["deleted files", 10, (v) => async (i) => (await v.api("POST", `upload?name=${i}.bin`, new Uint8Array(4_000_000))).ok ? v.api("DELETE", `file?path=Attachments/${i}.bin`) : v.api("POST", `upload?name=${i}.bin`, new Uint8Array(4_000_000))],
  ["brackets", 20, (v) => (i) => v.write("a.md", "[[a]] ".repeat(i * 100))],
  ["cards", 20, (v) => (i) => v.write(`${i}.md`, "- a >> b\n".repeat(200))],
  ["cards with much text", 20, (v) => (i) => v.write(`${i}.md`, `${"{{本}}".repeat(160)}${"本".repeat(7500)}\n\n`.repeat(2))],
  ["files", 600, (v) => (i) => v.write(`${i}.md`, "a\n")],
  ["folders", 600, (v) => (i) => v.write(`${i}/${"a/".repeat(90)}b.md`, "a\n")],
  ["the ids of reviews", 20, (v) => async (i) => {
    const [card] = (await (await v.api("GET", "cards")).json()) as DueCard[]
    return v.api("POST", "grade", { key: card.key, rating: 3, id: `${i}${"x".repeat(200_000)}` })
  }],
  ["properties", 20, (v) => (i) => v.api("PATCH", "courses", { path: "Bio/course.md", [`k${i}`]: "x".repeat(20_000) })],
])("refuses %s that grow too much", async (_, most, write) => {
  // Without the other limit, which would be reached first.
  vi.spyOn(performance, "now").mockReturnValue(0)
  const a = await visit()
  let calls = 0
  const next = write(a)
  expect(await fill((i) => (calls++ % 200 === 199 ? passed(MINUTE).then(() => next(i)) : next(i)), most)).toEqual([413, "demo_limit"])
  expect(sizeOf(join(dir, copies()[0]))).toBeLessThan(LIMITS.copy)
  // What is there can still be used.
  expect((await a.read("Inbox.md")).content).toBe("- a\n")
}, 60_000)

it("refuses to make a note of a file that is too large for one", async () => {
  const a = await visit()
  const { path } = await a.upload("a.txt", Buffer.from("[".repeat(LIMITS.brackets + 1)))
  expect(await a.status("POST", "rename", { from: path, to: "a.md" })).toBe(413)
  expect(await a.files()).toContain(path)
  expect(await a.status("POST", "rename", { from: path, to: "b.txt" })).toBe(200)
})

it("undoes a rename that would make the links in other notes too long", async () => {
  const a = await visit()
  await a.write("a.md", "x\n")
  const links = "[[a]] ".repeat(700)
  for (let i = 0; i < 12; i++) expect(await a.status("PUT", "file", { path: `${i}.md`, content: links })).toBe(200)
  expect(await a.status("POST", "rename", { from: "a.md", to: "b".repeat(190) })).toBe(413)
  for (let i = 0; i < 12; i++) expect((await a.read(`${i}.md`)).content).toBe(links)
  expect(await a.files()).toContain("a.md")
  expect(await a.status("POST", "rename", { from: "a.md", to: "b".repeat(300) })).toBe(413)
})

it("refuses bodies that are too large before and while they come", async () => {
  const a = await visit()
  expect(await a.status("POST", "upload?name=a", new Uint8Array(LIMITS.upload + 1))).toBe(413)
  expect(await a.status("PUT", "file", { path: "a.md", content: "x".repeat(LIMITS.json) })).toBe(413)
  let sent = 0
  const body = new ReadableStream({ pull: (c) => (sent++, c.enqueue(new Uint8Array(1_000_000))) })
  const answer = await ask("/demo/api/upload?name=a", { method: "POST", body, headers: { cookie: `fermate_demo=${a.id}` }, duplex: "half" } as RequestInit)
  expect([answer.status, sent < 15]).toEqual([413, true])
  expect(copies()).toEqual([])
})

it("says that it is full when there are too many copies, and still shows the app", async () => {
  vi.spyOn(performance, "now").mockReturnValue(0)
  const first = await visit("10.0.0.0")
  await first.write("Mine.md", "a\n")
  for (let i = 1; i < LIMITS.copies; i++) expect(await (await visit(`10.0.0.${i}`)).status("POST", "undo")).toBe(200)
  const late = await visit("10.0.1.1")
  const refused = await late.api("POST", "daily")
  expect([refused.status, refused.headers.get("retry-after"), await refused.json()]).toEqual([503, "60", { error: "demo_full" }])
  expect(await (await visit("10.0.1.2", "/en/demo")).status("POST", "daily")).toBe(503)
  expect(await late.files()).toContain("Inbox.md")
  expect((await late.page()).status).toBe(200)
  // Its database was closed for the others and is opened again.
  expect((await first.read("Mine.md")).content).toBe("a\n")
  await first.write("Mine.md", "b\n")
  await passed(60 * MINUTE)
  await vi.waitFor(() => expect(copies()).toEqual([]))
  expect(await late.status("POST", "daily")).toBe(200)
}, 60_000)

it("limits how much one address asks for", async () => {
  vi.spyOn(performance, "now").mockReturnValue(0)
  const from = "198.51.100.1"
  const a = await visit(from)
  const answers = await fill(async () => a.api("GET", "files"), 5000)
  expect(answers).toEqual([429, "demo_busy"])
  const page = await ask("/demo/", {}, from)
  expect([page.status, page.headers.get("content-type"), Number(page.headers.get("retry-after")) > 0, await page.text()]).toEqual([429, "text/plain; charset=UTF-8", true, expect.stringContaining("Die Demo ist gerade ausgelastet")])
  expect((await ask("/", {}, from)).status).toBe(200)
  expect(await (await visit()).status("GET", "files")).toBe(200)
  await passed(MINUTE)
  expect(await a.status("GET", "files")).toBe(200)
  // Copies count for an hour.
  expect(await fill(async () => (await passed(1000), (await visit(from)).api("POST", "undo")), LIMITS.each.copiesPerHour + 1)).toEqual([429, "demo_busy"])
  expect(copies()).toHaveLength(LIMITS.each.copiesPerHour)
}, 60_000)

it("stops the requests of one address that wait for each other once they took too long", async () => {
  const a = await visit()
  await a.write("a.md", "a\n")
  let now = 0
  vi.spyOn(performance, "now").mockImplementation(() => (now += 5000))
  const answers = await Promise.all(Array.from({ length: 10 }, () => a.status("GET", "files")))
  expect(answers).toEqual([200, 200, 200, ...Array(7).fill(429)])
})

it("answers others between the requests of one visitor", async () => {
  const visitor = await visit()
  await visitor.write("Mine.md", "- a\n")
  let turns = 0
  let timer: NodeJS.Immediate
  const turn = () => {
    turns++
    timer = setImmediate(turn)
  }
  turn()
  await Promise.all(Array.from({ length: 40 }, () => visitor.read("Mine.md")))
  clearImmediate(timer!)
  expect(turns).toBeGreaterThan(40)
})

it("limits the open connections of one address and takes back what they held", async () => {
  vi.useRealTimers()
  const { server, close } = await startDemo({ ...options, dir: join(root, "real"), port: 0 })
  const { port } = server.address() as AddressInfo
  try {
    const cookie = `fermate_demo=${cookieOf(await fetch(`http://127.0.0.1:${port}/demo/`))}`
    const stream = () => {
      const socket = connect(port, "127.0.0.1", () => socket.write(`GET /demo/api/events HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\n\r\n`))
      return socket
    }
    const status = async () => (await fetch(`http://127.0.0.1:${port}/demo/api/files`, { headers: { cookie } })).status
    const open = Array.from({ length: LIMITS.each.running }, stream)
    await vi.waitFor(async () => expect(await status()).toBe(429), 5000)
    for (const socket of open) socket.destroy()
    await vi.waitFor(async () => expect(await status()).toBe(200), 5000)
    // Reads never end the stream of a page, but HEAD would leave one behind.
    for (let i = 0; i < LIMITS.each.running + 5; i++) expect((await fetch(`http://127.0.0.1:${port}/demo/api/events`, { method: "HEAD", headers: { cookie } })).status).toBe(200)
    expect(await status()).toBe(200)
  } finally {
    server.close()
    server.closeAllConnections()
    await close()
  }
})

it("refuses changes that another website sends", async () => {
  const a = await visit()
  const daily = async (headers: Record<string, string>) => (await ask("/demo/api/daily", { method: "POST", headers: { host: "fermate.example", cookie: `fermate_demo=${a.id}`, ...headers } })).status
  expect(await daily({ origin: "https://attacker.example", "sec-fetch-site": "cross-site" })).toBe(403)
  expect(await daily({ origin: "null" })).toBe(403)
  expect(copies()).toEqual([])
  expect(await daily({ origin: HOST, "sec-fetch-site": "same-origin" })).toBe(200)
})
