import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import type { DueCard, VaultEvent } from "../../../packages/core/src/index"
import { type SaveId, Vault } from "../../../packages/core/src/node/vault"
import { startServer } from "../../../apps/server/src/index"

const [rustUrl, rustDir, dir, webDir, now] = process.argv.slice(2)
const HEADERS = ["cache-control", "content-security-policy", "content-type", "cross-origin-opener-policy", "cross-origin-resource-policy", "referrer-policy", "x-content-type-options", "x-frame-options"]

/** The first answers, which only the reference puts into its page. */
const START = /<script type="application\/json" id="start">.*?<\/script>/

/** Reads the events of a server until one is about this path. */
async function eventsUntil(res: Response, path: string): Promise<VaultEvent[]> {
  const events: VaultEvent[] = []
  let text = ""
  for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
    const lines = (text + chunk).split("\n")
    text = lines.pop()!
    for (const line of lines) {
      if (!line.startsWith("data: {")) continue
      const event = { deleted: false, ...JSON.parse(line.slice(6)) } as VaultEvent
      events.push(event)
      if (event.type === "file" && event.path === path) return events
    }
  }
  throw new Error("the events ended")
}

/** Everything the web app asks a server for, with the answers. */
async function session(base: string, vault: string): Promise<unknown[]> {
  const answers: unknown[] = []
  const call = async (method: string, url: string, body?: unknown, pick = (data: unknown) => data) => {
    const isJson = body !== undefined && !(body instanceof Uint8Array)
    const res = await fetch(base + url, { method, headers: isJson ? { "Content-Type": "application/json" } : {}, body: isJson ? JSON.stringify(body) : (body as BodyInit) })
    const headers = Object.fromEntries(HEADERS.map((name) => [name, res.headers.get(name)]))
    // The app says in its page what its charset is.
    if (!url.startsWith("/api/")) headers["content-type"] = /html|javascript/.exec(headers["content-type"] ?? "")?.[0] ?? null
    const text = Buffer.from(await res.arrayBuffer()).toString("latin1").replace(START, "")
    const data = headers["content-type"]?.startsWith("application/json") ? JSON.parse(Buffer.from(text, "latin1").toString()) : text
    // Only the words of an error may differ.
    const answer = res.ok || ["conflict", "graded"].includes(data.error) ? pick(data) : typeof data === "string" ? "" : Object.keys(data)
    answers.push({ call: `${method} ${url}`, status: res.status, headers, answer })
    return data
  }
  const get = (path: string, params: Record<string, string> = {}) => call("GET", `/api/${path}?${new URLSearchParams(params)}`)
  const post = (path: string, body?: unknown) => call("POST", `/api/${path}`, body)
  const saved = ({ hash, error, current, arrived }: Record<string, unknown>) => ({ hash, error, current, arrived })
  const onlyHash = (data: unknown) => (data as { hash: string }).hash

  const live = await fetch(`${base}/api/events`)
  const [maps, caches] = ["Linear Algebra/02 Linear Maps.md", "Rechnerarchitektur/03 Caches.md"]
  for (const path of ["health", "files", "tags", "cards", "due", "stats", "courses", "plan", "aliases", "templates", "ai"]) await get(path)
  for (const path of [maps, "Inbox.md"]) {
    for (const about of ["file", "backlinks", "cards", "due", "unlinked", "raw"]) await get(about, { path })
  }
  for (const path of ["", "none.md", "../out.md", ".fermate/reviews.jsonl"]) for (const about of ["file", "raw"]) await get(about, { path })
  for (const course of ["Linear Algebra", "none"]) for (const about of ["due", "stats"]) await get(about, { course })
  await get("due", { path: "Linear Algebra/" })
  await get("due", { limit: "3" })
  for (const q of ["cache", "eigen val", "", "\"*"]) await get("search", { q })
  await get("search", { q: "a", limit: "2" })
  await get("search", { limit: "2" })
  await get("tag", { tag: "example" })
  for (const target of ["LA", "03 Caches", "03 Caches#Top", "course.md#a#b", "none", "course"]) {
    for (const from of [{}, { from: maps }]) {
      await get("resolve", { target, ...from })
      await get("resolve", { target, ...from, markdown: "true" })
      await get("preview", { target, ...from })
    }
  }
  await get("raw", { path: "Script.js" })
  for (const target of ["Script.js", "cache-hierarchy.svg", "Caches in a Nutshell.pdf", "none.png"]) await get("embed", { target })

  const { hash } = await get("file", { path: "Inbox.md" })
  const save = (path: string, content: string, baseHash?: string | null, save?: SaveId) => call("PUT", "/api/file", { path, content, baseHash, save }, saved)
  await save("Inbox.md", "# Inbox\n\n- Ä >> B\n- C <> D\n- {{E}} and {{F}}\n", hash)
  await save("Inbox.md", "lost", hash)
  await save("Inbox.md", "lost", null)
  await save("New.md", "- a\n", null)
  await save("New.md", "- b\n")
  for (const n of [1, 1, 2]) await save("New.md", `- ${n}\n`, undefined, { page: "p", n })
  await post("file", { path: "Bio/Cell", content: "# Cell\n\nThe [[New]] note #bio\n" })
  await post("file", { path: "Bio/Cell" })
  await post("file", { path: "Empty" })
  await call("POST", "/api/append", { path: "New.md", markdown: "- Bio/Cell and the Cell" }, onlyHash)
  await get("unlinked", { path: "Bio/Cell.md" })
  await post("link-mention", { path: "New.md", line: 1, target: "Bio/Cell.md" })
  await post("link-mention", { path: "New.md", line: 1, target: "none.md" })
  await post("rename", { from: "New.md", to: "Bio/Newer.md" })
  await post("rename", { from: "none.md", to: "x.md" })
  await post("rename", { from: "Empty.md", to: "Inbox.md" })
  await post("rename-folder", { from: "Bio", to: "Biology" })
  await get("file", { path: "Biology/Cell.md" })
  await post("blockref", { path: caches, line: 6 })
  await post("blockref", { path: caches, line: 9999 })
  await post("daily")
  await post("daily")
  await post("ai/cards", { path: maps })

  // Larger than what web servers take by default.
  const pdf = new Uint8Array(3_000_000).fill(37)
  for (const name of ["a:b  c.pdf", "a:b  c.pdf", ""]) await call("POST", `/api/upload?${new URLSearchParams({ name })}`, pdf)
  await get("raw", { path: "Attachments/a-b c 2.pdf" })
  await post("append", { path: "Latin.md", markdown: "x" })

  const due = (await get("due")) as DueCard[]
  const fromInbox = (await get("due", { path: "Inbox.md" })) as DueCard[]
  for (const [i, { key }] of [...fromInbox, ...due.slice(0, 4)].entries()) await post("grade", { key, rating: (i % 4) + 1, ms: 1200 })
  await post("grade", { key: due[0].key, rating: 3 })
  // The clock of the computer may be set back while a card is shown.
  await post("grade", { key: due[0].key, rating: 3, ms: -5 })
  await post("grade", { key: due[0].key, rating: 5 })
  await post("grade", { key: "none:f", rating: 3 })
  // An answer that is sent again, and one from a window that still shows the card as it was.
  const { key, reps } = due.find((card) => card.blockId)!
  for (const shown of [{ id: "first", reps }, { id: "first", reps }, { id: "second", reps }, { id: "second", reps: reps + 1 }, { id: "second" }]) await post("grade", { key, rating: 3, ...shown })
  const late = due.filter((card) => card.blockId && card.key !== key)
  for (const [i, ago] of [3 * 86_400_000, -5].entries()) await post("grade", { key: late[i].key, rating: 2, ago })
  for (const ago of [1e15, 1e300, 3.5, "3600000", null]) await post("grade", { key: late.at(-1)!.key, rating: 2, ago })
  for (const id of ["first", "first", "none"]) await post("undo", { id })
  await post("undo")
  for (const path of ["stats", "plan", "due", "cards"]) await get(path)

  const course = (patch: object) => call("PATCH", "/api/courses", { path: "Linear Algebra/course.md", ...patch }, onlyHash)
  await course({ exam: "2031-02-03", exam_mode: true, retention: 0.95 })
  await get("courses")
  await get("due", { course: "Linear Algebra" })
  await course({ exam: null })
  await get("file", { path: "Linear Algebra/course.md" })

  const highlight = { pdf: "Rechnerarchitektur/Some paper.pdf", page: 3, text: " two\n  lines " }
  await post("highlight", highlight)
  await post("highlight", { ...highlight, card: { front: "a\nb", back: " c " } })
  await post("highlight", { ...highlight, text: "std::move is a cast", card: { front: "What does std::move do?", back: "casts" } })
  await post("highlight", { ...highlight, text: "std::move is a cast" })
  await post("highlight", { ...highlight, card: { front: "a", back: " " } })
  await get("file", { path: "Rechnerarchitektur/Some paper highlights.md" })
  await post("highlight", { ...highlight, note: "Inbox.md" })
  const cards = [
    { type: "basic", front: "a\n \n b ", back: "c" },
    { type: "reverse", front: "a", back: "b" },
    { type: "concept", front: "a", back: "b" },
    { type: "cloze", front: "{{a}} b", back: "" },
    { type: "multiline", front: "a", back: "- b\r\n\n * c\n-d\n- \n" },
    { front: "a", back: "b" },
    { front: "{{a}}" },
  ]
  await post("cards", { path: "Inbox", cards })
  await post("cards", { path: "Inbox.md", cards: [cards[0], { front: "no gap" }] })
  await get("file", { path: "Inbox.md" })

  // Agents. Each request stands alone.
  const mcp = async (message: unknown, headers: Record<string, string> = {}, method = "POST") => {
    const sent = method === "GET" || method === "HEAD" ? undefined : typeof message === "string" ? message : JSON.stringify(message)
    const res = await fetch(`${base}/mcp`, { method, headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers }, body: sent })
    const type = res.headers.get("content-type")
    // The stream never ends.
    const text = type === "text/event-stream" ? (await res.body!.cancel(), "") : await res.text()
    const data = type === "application/json" && text ? JSON.parse(text) : text
    // A tool answers with JSON as text, whose ids and hashes are named like all others.
    for (const { result } of [data].flat()) if (result?.content && !result.isError) result.content[0].text = JSON.parse(result.content[0].text)
    const names = [...HEADERS, "allow", "x-accel-buffering"]
    answers.push({ call: `mcp ${method} ${String(JSON.stringify(message)).slice(0, 200)}`, status: res.status, headers: Object.fromEntries(names.map((name) => [name, res.headers.get(name)])), answer: data })
    return data
  }
  const rpc = (method: string, params?: object, id: unknown = 1) => ({ jsonrpc: "2.0", id, method, params })
  const tool = (name: string, args: object = {}) => mcp(rpc("tools/call", { name, arguments: args }))
  const ping = rpc("ping", undefined, "a")
  const initialized = { jsonrpc: "2.0", method: "notifications/initialized" }
  const initialize = (protocolVersion: string) => rpc("initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "test", version: "1" } })
  const old = { "mcp-protocol-version": "1999-01-01" }
  await mcp(initialize("2025-06-18"))
  await mcp(initialize("1999-01-01"), old)
  for (const message of [initialized, ping, rpc("none"), rpc("tools/list"), [ping, initialized, rpc("ping", {}, 2)], [ping], [initialized], [], { jsonrpc: "2.0", id: 1, result: {} }]) await mcp(message)
  const invalid = [{ id: 1, method: "ping" }, { ...ping, extra: 1 }, { ...ping, id: 1.5 }, { ...ping, params: [] }, "1", "{", [initialize("2025-06-18"), ping], Array(101).fill(ping)]
  for (const message of invalid) await mcp(message)
  await mcp(rpc("ping", { large: "x".repeat(5_000_000) }))
  await mcp(ping, { Accept: "application/json" })
  await mcp(ping, { "Content-Type": "text/plain" })
  await mcp(ping, { "Content-Type": "Application/JSON; charset=utf-8" })
  await mcp(ping, { "mcp-protocol-version": "2025-03-26" })
  await mcp(ping, old)
  for (const method of ["GET", "DELETE", "PUT", "HEAD"]) await mcp(undefined, {}, method)
  await mcp(undefined, { Accept: "application/json" }, "GET")
  for (const method of ["GET", "DELETE"]) await mcp(undefined, old, method)

  await tool("create", { path: "Agent", content: "- Agent >> question ^g-agent1\n" })
  await tool("create", { path: "Agent", content: "" })
  await tool("update_block", { blockId: "g-agent1", text: "Agent >> answer" })
  await tool("read", { blockId: "g-agent1" })
  await tool("read", { path: "Agent" })
  await tool("search", { query: "agent" })
  const made = await tool("create_cards", { path: "Agent", cards: [{ front: "from", back: "an agent" }] })
  const key = made.result?.content[0].text.cards[0].key
  await tool("grade_card", { key, rating: "good", reps: 0 })
  await tool("grade_card", { key, rating: "good", reps: 0 })
  for (const name of ["get_due_cards", "quiz", "get_study_plan", "stats", "none"]) await tool(name)
  await tool("create_cards", { path: "Agent", cards: [] })
  await mcp([rpc("tools/call", { name: "create", arguments: { path: "One", content: "1\n" } }), rpc("tools/call", { name: "read", arguments: { path: "One" } }, 2)])
  await get("file", { path: "Agent.md" })
  await call("DELETE", `/api/file?path=Biology/Cell.md`)
  await call("DELETE", `/api/file?path=Biology/Cell.md`)
  await get("files")

  for (const path of ["/", "/note/Inbox.md", "/note/a%20b/%C3%84.md", "/note/50%.md", "/%C3/%zz", "/review", "/assets/app-1.js", "/assets/gone.js", "/pdf.worker.mjs", "/%2e%2e/secret.txt", "/..%2fsecret.txt"]) await call("GET", path)

  writeFileSync(join(vault, "Outside.md"), "- a >> b\n")
  const events = await eventsUntil(live, "Outside.md")
  answers.push({ call: "events", answer: events })
  return answers
}

/** New ids and the hashes of notes that have them are named in the order in which they appear. */
function named(answers: unknown[]): unknown[] {
  const names = new Map<string, string>()
  const name = (kind: string, text: string) => names.get(text) ?? (names.set(text, `${kind}-${names.size}`), names.get(text)!)
  return JSON.parse(JSON.stringify(answers).replace(/g-[0-9a-z]{6}|"[0-9a-f]{12,64}"/g, (text) => (text.startsWith("g") ? name("id", text) : `"${name("hash", text)}"`)))
}

/** Every value that is not the same. The files of one vault are a little older. */
function differences(reference: unknown, rust: unknown, place: string): unknown[] {
  if (typeof reference === "number" && typeof rust === "number") {
    if (Math.abs(reference - rust) < (place.endsWith("mtime") ? 120_000 : 1e-12)) return []
  } else if (typeof reference === "object" && typeof rust === "object" && reference && rust) {
    const keys = new Set([...Object.keys(reference), ...Object.keys(rust)])
    return [...keys].flatMap((key) => differences(reference[key as never], rust[key as never], `${place} ${key}`))
  }
  return reference === rust ? [] : [{ place, reference, rust }]
}

const vault = await Vault.open(dir, { watch: true, now: () => new Date(Number(now)) })
const server = await startServer({ vault, webDir, port: 0 })
const reference = named(await session(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, dir))
const rust = named(await session(rustUrl, rustDir))
const found = reference.flatMap((answer, i) => differences(answer, rust[i], (answer as { call: string }).call))

const notes = (root: string) => {
  const paths = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".md")).sort()
  return named(paths.map((path) => [path, readFileSync(join(root, path), "latin1")]))
}
found.push(...differences(notes(dir), notes(rustDir), "notes"))
process.stdout.write(JSON.stringify(found.slice(0, 20)), () => process.exit(0))
