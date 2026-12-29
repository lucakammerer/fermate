import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs"
import type { Server } from "node:http"
import { join } from "node:path"
import { setImmediate } from "node:timers/promises"
import { type Card, type ParsedNote, cardsFromNote, dayKey, parseNote } from "@fermate/core"
import { Vault, addDemoHistory } from "@fermate/core/node"
import type { HttpBindings } from "@hono/node-server"
import { type Context, Hono } from "hono"
import { getCookie, setCookie } from "hono/cookie"
import { HTTPException } from "hono/http-exception"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import { events, vaultApi } from "./api"
import { address } from "./brake"
import { FRESH, MIME, appFiles, listen, plainServer, website, withStart } from "./web"

const [KB, MB, SECOND, MINUTE] = [1000, 1_000_000, 1000, 60_000]

/** Chosen for a container with 512 MB, see docs/architecture.md. */
export const LIMITS = {
  /** From the first change until a copy is deleted. */
  life: 60 * MINUTE,
  /** How long after opening the page a copy can still be started. */
  start: 12 * 60 * MINUTE,
  copies: 200,
  /** Copies with an open database. The others wait on the disk. */
  open: 20,
  /** The bytes on the disk, with index and trash. */
  copy: 20 * MB,
  /** How much the index can grow with one note, and the text of all cards, which is in the memory. */
  index: 3 * MB,
  allCopies: 1000 * MB,
  entries: 500,
  path: 200,
  note: 50 * KB,
  /** Of all notes together. Changing a name looks through all of them. */
  notes: 500 * KB,
  /** Brackets in a note, as each one takes time in every search for links and cards. */
  brackets: 3000,
  cards: 1000,
  log: 1 * MB,
  upload: 5 * MB,
  json: 300 * KB,
  /** Bytes of requests and answers in the memory. */
  held: 25 * MB,
  /** Requests without a complete answer, which event streams are too. */
  running: 1000,
  /** Of one address, which a whole university can share. */
  each: { held: 12 * MB, running: 60, copiesPerHour: 30, workPerMinute: 12 * SECOND },
}

/** Counts for a request in addition to the time that it takes. */
const WORK = 4
const BUG = "The demo has a bug"
/** Instead of a page. */
const CLOSED = "Die Demo ist gerade ausgelastet. Versuch es in ein paar Minuten noch einmal.\n\nThe demo is busy right now. Try again in a few minutes.\n"
const COOKIE = "fermate_demo"
/** Where the app is, with the notes in this language. */
const BASES = { de: "/demo", en: "/en/demo" }
type Lang = keyof typeof BASES
/** These run no script and lead to nothing else. Everything else that was uploaded is only saved. */
const SHOWN = [".png", ".jpg", ".gif", ".webp", ".pdf", ".md", ".txt"].map((ending) => MIME[ending])
const BLOCK = 4096

interface Sample {
  dir: string
  vault: Vault
  api: Hono
}

/** The vault of one visitor. */
interface Copy {
  id: string
  lang: Lang
  dir: string
  ends: number
  used: number
  bytes: number
  entries: number
  vault?: Vault
  api?: Hono
  isOver: boolean
  /** Its requests run one after the other. */
  queue: Promise<unknown>
  timer: NodeJS.Timeout
}

interface Visitor {
  held: number
  running: number
  work: number
  workUntil: number
  copies: number
  copiesUntil: number
}

const refusal = (status: ContentfulStatusCode, error: string, headers: Record<string, string> = {}) => new HTTPException(status, { res: Response.json({ error }, { status, headers }) })
const over = () => refusal(410, "demo_over")
const full = () => refusal(503, "demo_full", { "Retry-After": "60" })
const missing = () => refusal(404, "Not found")
const busy = (seconds: number) => refusal(429, "demo_busy", { "Retry-After": String(Math.max(1, Math.ceil(seconds))) })
const tooLarge = () => refusal(413, "demo_limit")

const sizeOfJson = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

/** At most what the index takes for a note. The search has each text up to three times and the words apart from it, and the names again with each line. */
function sizeInIndex(path: string, text: string, { title, frontmatter, blocks, links }: ParsedNote, cards: Card[]): number {
  const names = Math.min(sizeOfJson([title, path, frontmatter.aliases ?? frontmatter.alias]), 2000)
  return sizeOfJson(frontmatter) + sizeOfJson(cards) + 5 * (Buffer.byteLength(text) + names * (blocks.length + links.length + cards.length))
}

/** What a folder takes on the disk. */
function sizeOf(dir: string): { bytes: number; entries: number } {
  const total = { bytes: BLOCK, entries: 1 }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    const { bytes, entries } = entry.isDirectory() ? sizeOf(path) : { bytes: Math.ceil(lstatSync(path).size / BLOCK) * BLOCK, entries: 1 }
    total.bytes += bytes
    total.entries += entries
  }
  return total
}

export interface DemoOptions {
  webDir: string
  /** The sample notes, in a folder for each language. */
  source: string
  /** Belongs to the demo alone and is emptied at the start and at the end. */
  dir: string
}

/** The website, and next to it the app with a vault of its own for everyone who changes something in it. */
export async function createDemo({ webDir, source, dir }: DemoOptions): Promise<{ app: Hono; close: () => Promise<void> }> {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // The exams, the days in the statistics and midnight are those of the visitors.
  process.env.TZ = "Europe/Berlin"

  const copies = new Map<string, Copy>()
  /** The ids of deleted copies, for as long as they could start another one. */
  const ended = new Map<string, number>()
  const visitors = new Map<string, Visitor>()
  const streams = new Map<string, Set<(e: object) => void>>()
  const all = { held: 0, running: 0 }
  let reported = 0
  /** Visitors can cause errors on purpose, and the log should not fill the disk. */
  const report = (e: unknown) => {
    if (Date.now() < reported + MINUTE) return
    reported = Date.now()
    // The message can have the names and texts of a visitor in it, which must not outlive the copy.
    const { name, code, stack = "" } = e as NodeJS.ErrnoException
    console.error([name, code, ...stack.split("\n").filter((line) => line.startsWith("    at "))].filter(Boolean).join("\n"))
  }

  let day = ""
  let samples: Partial<Record<Lang, Promise<Sample>>> = {}
  const makeSample = async (lang: Lang): Promise<Sample> => {
    const folder = join(dir, `sample-${day}-${lang}`)
    rmSync(folder, { recursive: true, force: true })
    cpSync(join(source, lang), folder, { recursive: true, preserveTimestamps: true })
    const vault = await Vault.open(folder)
    await addDemoHistory(vault)
    return { dir: folder, vault, api: vaultApi(vault, report) }
  }
  /** The dates in it are relative to today, so there is a new one for every day. It takes memory from the first visitor on who wants this language. */
  const currentSample = (lang: Lang): Promise<Sample> => {
    const today = dayKey(new Date())
    if (day !== today) {
      const before = Object.values(samples)
      day = today
      samples = {}
      // Requests that began before midnight may still use the old ones.
      setTimeout(() => {
        for (const sample of before) sample.then(async (old) => (await old.vault.close(), rmSync(old.dir, { recursive: true, force: true }))).catch(() => {})
      }, MINUTE).unref()
    }
    const now = samples
    return (now[lang] ??= makeSample(lang).catch((e: unknown) => {
      delete now[lang]
      throw e
    }))
  }

  /** An id shows by itself that it is from here, so nothing has to be kept for a page that was only looked at. */
  const secret = randomBytes(32)
  const signed = (text: string) => `${text}.${createHmac("sha256", secret).update(text).digest("base64url")}`
  const newId = () => signed(`${randomBytes(16).toString("base64url")}.${Date.now().toString(36)}`)
  /** How long this id can still start a copy, or zero. */
  const startsFor = (id: string): number => {
    const text = id.slice(0, id.lastIndexOf("."))
    const [given, right] = [Buffer.from(id), Buffer.from(signed(text))]
    if (given.length !== right.length || !timingSafeEqual(given, right) || ended.has(id)) return 0
    return Math.max(0, parseInt(text.split(".")[1], 36) + LIMITS.start - Date.now())
  }

  const visitorOf = (from: string): Visitor => {
    const now = Date.now()
    let visitor = visitors.get(from)
    if (!visitor) {
      if (visitors.size >= 50_000) throw full()
      visitors.set(from, (visitor = { held: 0, running: 0, work: 0, workUntil: 0, copies: 0, copiesUntil: 0 }))
    }
    if (visitor.workUntil <= now) Object.assign(visitor, { work: 0, workUntil: now + MINUTE })
    if (visitor.copiesUntil <= now) Object.assign(visitor, { copies: 0, copiesUntil: now + 60 * MINUTE })
    return visitor
  }

  const end = (copy: Copy): Promise<unknown> => {
    if (copy.isOver) return copy.queue
    copy.isOver = true
    copies.delete(copy.id)
    ended.set(copy.id, Date.now() + LIMITS.start)
    clearTimeout(copy.timer)
    for (const send of streams.get(copy.id) ?? []) send({ type: "demo_over" })
    return (copy.queue = copy.queue
      .then(() => copy.vault?.close())
      .catch(report)
      .then(() => rmSync(copy.dir, { recursive: true, force: true })))
  }

  /** Whether this may be written into a copy. Everything that writes notes, files and reviews asks here first. */
  const allow = (copy: Copy) => (path: string, content: string | Uint8Array) => {
    const size = Buffer.byteLength(content)
    const others = [...copies.values()].reduce((sum, c) => sum + c.bytes, 0)
    if (others + size > LIMITS.allCopies) throw full()
    if (copy.bytes + size + LIMITS.index > LIMITS.copy || path.length > LIMITS.path) throw tooLarge()
    if (path === "reviews.jsonl") {
      if ((lstatSync(join(copy.vault!.dir, path), { throwIfNoEntry: false })?.size ?? 0) + size > LIMITS.log) throw tooLarge()
    } else if (copy.entries >= LIMITS.entries && !existsSync(join(copy.dir, path))) throw tooLarge()
    else if (/\.md$/i.test(path)) {
      const text = Buffer.from(content).toString()
      const others = copy.vault!.files().filter((f) => f.kind === "note" && f.path !== path)
      if (size > LIMITS.note || others.reduce((sum, f) => sum + f.size, size) > LIMITS.notes || text.replace(/[^[\](){}<>]+/g, "").length > LIMITS.brackets) throw tooLarge()
      const note = parseNote(path, text)
      const cards = cardsFromNote(path, note)
      const all = [...copy.vault!.cards().filter((c) => c.path !== path), ...cards]
      const index = sizeInIndex(path, text, note, cards)
      if (all.length > LIMITS.cards || index > LIMITS.index || sizeOfJson(all) > LIMITS.index) throw tooLarge()
      copy.bytes += index
    }
    copy.bytes += size
  }

  const openCopy = async (copy: Copy): Promise<void> => {
    if (copy.vault) return
    if (!existsSync(copy.dir)) cpSync((await currentSample(copy.lang)).dir, copy.dir, { recursive: true, preserveTimestamps: true })
    copy.vault = await Vault.open(copy.dir, { allow: (path, content) => allow(copy)(path, content) })
    copy.vault.on("event", (e: object) => {
      for (const send of streams.get(copy.id) ?? []) send(e)
    })
    copy.api = vaultApi(copy.vault, report)
    Object.assign(copy, sizeOf(copy.dir))
    const opened = [...copies.values()].filter((c) => c.vault && c !== copy).sort((a, b) => a.used - b.used)
    for (const other of opened.slice(0, Math.max(0, opened.length + 1 - LIMITS.open))) {
      other.queue = other.queue
        .then(() => {
          const { vault } = other
          other.vault = other.api = undefined
          return vault?.close()
        })
        .catch(report)
    }
  }

  const startCopy = (id: string, lang: Lang, visitor: Visitor): Copy => {
    if (visitor.copies >= LIMITS.each.copiesPerHour) throw busy((visitor.copiesUntil - Date.now()) / SECOND)
    if (copies.size >= LIMITS.copies) throw full()
    visitor.copies++
    const timer = setTimeout(() => void end(copy), LIMITS.life).unref()
    // The name of the folder says nothing about the id.
    const copy: Copy = { id, lang, dir: join(dir, `copy-${randomBytes(12).toString("hex")}`), ends: Date.now() + LIMITS.life, used: 0, bytes: 0, entries: 0, isOver: false, queue: Promise.resolve(), timer }
    copies.set(id, copy)
    return copy
  }

  let turns = Promise.resolve()
  /** Reads and answers the requests of others first. Without it, many requests at once are one long piece of work. */
  const turn = () => (turns = turns.then(() => setImmediate()))

  /** Runs `job` with the API of a copy, once all that came before is done. */
  const inCopy = <T>(copy: Copy, job: (api: Hono) => Promise<T>): Promise<T> => {
    const done = copy.queue.then(async () => {
      await turn()
      if (copy.isOver) throw over()
      copy.used = Date.now()
      try {
        await openCopy(copy)
      } catch (e) {
        report(e)
        void end(copy)
        throw full()
      }
      return job(copy.api!)
    })
    copy.queue = done.catch(() => {})
    return done
  }

  const copyOf = (id: string): Copy | undefined => {
    const copy = copies.get(id)
    if (copy && copy.ends > Date.now()) return copy
    if (copy) void end(copy)
  }

  /** What a request holds until its answer is sent, for its address and for all. */
  const hold = (c: Context, visitor: Visitor) => {
    let bytes = 0
    all.running++
    visitor.running++
    const release = () => {
      for (const count of [all, visitor]) {
        count.held -= bytes
        count.running--
      }
    }
    const { outgoing } = (c.env ?? {}) as Partial<HttpBindings>
    outgoing?.once("close", release)
    return {
      add: (more: number) => {
        bytes += more
        for (const count of [all, visitor]) count.held += more
        if (visitor.held > LIMITS.each.held) throw busy(10)
        if (all.held > LIMITS.held) throw busy(10)
      },
      /** Without a connection, as in tests. */
      done: () => !outgoing && release(),
    }
  }

  const expectRested = (visitor: Visitor) => {
    if (visitor.work >= LIMITS.each.workPerMinute) throw busy((visitor.workUntil - Date.now()) / SECOND)
  }

  const worked = async <T>(visitor: Visitor, job: () => Promise<T>): Promise<T> => {
    await turn()
    // Many requests can come at once and then wait for each other.
    expectRested(visitor)
    const start = performance.now()
    try {
      return await job()
    } finally {
      visitor.work += WORK + performance.now() - start
    }
  }

  const app = plainServer()
  website(app, join(webDir, "site"))
  app.onError((e, c) => {
    if (!(e instanceof HTTPException)) report(e)
    const answer = e instanceof HTTPException ? e.getResponse() : Response.json({ error: BUG }, { status: 500 })
    if (Object.values(BASES).some((base) => c.req.path.startsWith(`${base}/api/`))) return answer
    return c.text(CLOSED, answer.status as ContentfulStatusCode, Object.fromEntries([...answer.headers].filter(([name]) => name === "retry-after")))
  })

  const demo = async (c: Context, job: (visitor: Visitor, held: ReturnType<typeof hold>) => Promise<Response>): Promise<Response> => {
    const visitor = visitorOf(address(c))
    expectRested(visitor)
    if (visitor.running >= LIMITS.each.running) throw busy(10)
    if (all.running >= LIMITS.running) throw full()
    const held = hold(c, visitor)
    try {
      return await job(visitor, held)
    } finally {
      held.done()
    }
  }

  const bodyOf = async (c: Context, held: ReturnType<typeof hold>): Promise<Buffer<ArrayBuffer> | undefined> => {
    const limit = c.req.path.endsWith("/api/upload") ? LIMITS.upload : LIMITS.json
    if (Number(c.req.header("content-length") ?? 0) > limit) throw tooLarge()
    if (!c.req.raw.body) return
    const parts: Uint8Array[] = []
    let size = 0
    for await (const part of c.req.raw.body) {
      if ((size += part.length) > limit) throw tooLarge()
      held.add(part.length)
      parts.push(part)
    }
    return Buffer.concat(parts)
  }

  /** An answer as the visitor may see it. */
  const shown = async (answer: Response, held: ReturnType<typeof hold>): Promise<Response> => {
    // The text of an error can have a path of the server in it.
    if (answer.status >= 500) return Response.json({ error: answer.status === 503 ? "demo_full" : BUG }, { status: answer.status })
    const headers = new Headers(answer.headers)
    headers.set("Cache-Control", "private, no-store")
    if (!headers.has("Content-Security-Policy")) {
      const body = await answer.arrayBuffer()
      held.add(body.byteLength)
      return new Response(body, { status: answer.status, headers })
    }
    // A file of the visitor.
    headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
    if (!SHOWN.includes(headers.get("Content-Type")!)) headers.set("Content-Disposition", "attachment")
    return new Response(answer.body, { status: answer.status, headers })
  }

  for (const [lang, base] of Object.entries(BASES) as [Lang, string][]) {
    app.get(base, (c) => c.redirect(`${base}/`, 307))
    app.use(`${base}/*`, async (c, next) => {
      await next()
      // Crawlers have to come here to see that they should not keep it.
      c.header("X-Robots-Tag", "noindex")
    })
    app.get(`${base}/api/events`, (c) =>
      demo(c, async () => {
        const id = getCookie(c, COOKIE) ?? ""
        if (!copyOf(id) && !startsFor(id)) throw over()
        return events(c, (send) => {
          const others = streams.get(id) ?? new Set()
          streams.set(id, others.add(send))
          return () => {
            others.delete(send)
            if (!others.size) streams.delete(id)
          }
        })
      }),
    )
    app.all(`${base}/api/*`, (c) =>
      demo(c, async (visitor, held) => {
        const id = getCookie(c, COOKIE) ?? ""
        const isRead = ["GET", "HEAD"].includes(c.req.method)
        const { api } = await currentSample(lang)
        const method = isRead ? "GET" : c.req.method
        if (!api.routes.some((r) => r.method === method && r.path === c.req.path.slice(base.length))) throw missing()
        if (!copyOf(id) && !startsFor(id)) throw over()
        const url = new URL(c.req.url)
        const headers = { "Content-Type": c.req.header("content-type") ?? "" }
        const request = new Request(new URL(url.pathname.slice(base.length) + url.search, "http://demo"), { method: c.req.method, headers, body: await bodyOf(c, held) })
        // All of this at once, so that several first calls make one copy.
        const copy = copyOf(id) ?? (!isRead && startsFor(id) ? startCopy(id, lang, visitor) : undefined)
        if (!copy && !isRead) throw over()
        const ask = (api: Hono) => worked(visitor, async () => api.request(request))
        const answer = copy
          ? await inCopy(copy, async (api) => {
              const answer = await ask(api)
              if (!isRead) Object.assign(copy, sizeOf(copy.dir))
              return answer
            })
          : await ask(api)
        return shown(answer, held)
      }),
    )

    appFiles(app, webDir, base, (c, html) =>
      demo(c, async (visitor, held) => {
        const id = getCookie(c, COOKIE) ?? ""
        const copy = copyOf(id)
        // Another tab with the same id may start the copy, but not one that is about to expire.
        if (!copy && startsFor(id) < LIMITS.life) {
          const secure = c.req.header("x-forwarded-proto") === "https" || new URL(c.req.url).protocol === "https:"
          setCookie(c, COOKIE, newId(), { path: base, httpOnly: true, sameSite: "Lax", secure, maxAge: LIMITS.start / SECOND })
        }
        const fill = (api: Hono) => worked(visitor, () => withStart(html.replace("<html", `<html data-demo="${lang}"`), c, base, (url) => api.request(url)))
        const page = copy ? await inCopy(copy, fill) : await fill((await currentSample(lang)).api)
        held.add(Buffer.byteLength(page))
        return c.html(page, 200, { "Cache-Control": FRESH })
      }),
    )
  }

  // The server does not start without notes.
  await currentSample("de")
  const sweep = setInterval(() => {
    const now = Date.now()
    for (const [id, until] of ended) if (until <= now) ended.delete(id)
    for (const [from, v] of visitors) if (!v.running && v.workUntil <= now && v.copiesUntil <= now) visitors.delete(from)
  }, MINUTE).unref()

  const close = async () => {
    clearInterval(sweep)
    await Promise.all([...copies.values()].map(end))
    for (const sample of Object.values(samples)) await (await sample).vault.close()
    rmSync(dir, { recursive: true, force: true })
  }
  return { app, close }
}

export async function startDemo({ port, hostname, ...opts }: DemoOptions & { port: number; hostname?: string }): Promise<{ server: Server; close: () => Promise<void> }> {
  let app = new Hono().notFound((c) => c.text(CLOSED, 503))
  // The port comes first, as another server on it still uses the folder.
  const server = await listen((...request) => app.fetch(...request), port, hostname)
  const demo = await createDemo(opts).catch((e: unknown) => {
    // An open port would keep the process alive without a demo.
    server.close()
    throw e
  })
  app = demo.app
  // Who sends or reads nothing for so long is gone.
  server.requestTimeout = MINUTE
  server.timeout = 2 * MINUTE
  server.maxConnections = 2 * LIMITS.running
  return { server, close: demo.close }
}
