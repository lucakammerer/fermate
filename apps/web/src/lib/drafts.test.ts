import { type VaultEvent, parseNote } from "@fermate/core"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { ApiError, api } from "./api"
import { type Draft, Drafts, statusOf } from "./drafts"

const hashOf = (content: string) => `sha of ${content}`

/** A server with its vault. Every write is sent to all pages at once, before its answer. */
class Server {
  files = new Map<string, string>()
  pages: Drafts[] = []
  latency = 10
  offline = false
  /** Links in a note that a move changes. */
  relink: (content: string, to: string) => string = (content) => content
  /** The next save is done, but its answer is lost. */
  loseAnswer = false
  /** The last save of each draft, as both servers remember it. */
  saves = new Map<string, number>()
  running = 0
  most = 0
  reads = 0

  emit(e: VaultEvent) {
    for (const p of this.pages) p.event(e)
  }
  write(path: string, content: string) {
    this.files.set(path, content)
    this.emit({ type: "file", path, hash: hashOf(content) })
  }
  delete(path: string) {
    this.files.delete(path)
    this.emit({ type: "file", path, deleted: true })
  }
  mv(from: string, to: string) {
    const content = this.files.get(from)!
    this.delete(from)
    this.write(to, this.relink(content, to))
  }

  private async request<T>(job: () => T): Promise<T> {
    this.most = Math.max(this.most, ++this.running)
    try {
      await wait(this.latency / 2)
      if (this.offline) throw new TypeError("Failed to fetch")
      const r = job()
      await wait(this.latency / 2)
      return r
    } finally {
      this.running--
    }
  }
  file = (path: string) =>
    this.request(() => {
      this.reads++
      const content = this.files.get(path)
      if (content === undefined) throw new ApiError(404, { error: `Not found: ${path}` })
      return { content, hash: hashOf(content) }
    })
  save = (path: string, content: string, base: string | null, save?: { page: string; n: number }) =>
    this.request(() => {
      const current = this.files.get(path)
      const hash = current === undefined ? null : hashOf(current)
      const arrived = !!save && (this.saves.get(save.page) ?? -1) >= save.n
      if (arrived || hash !== base) throw new ApiError(409, { error: "conflict", current: current ?? "", hash: hash ?? "", arrived })
      if (save) this.saves.set(save.page, save.n)
      this.write(path, content)
      if (this.loseAnswer) {
        this.loseAnswer = false
        throw new TypeError("Failed to fetch")
      }
      return { hash: hashOf(content) }
    })
  rename = (from: string, to: string) => this.request(() => (this.mv(from, to), { path: to, updated: [] }))
  renameFolder = (from: string, to: string) =>
    this.request(() => {
      const folder = to.replace(/^\.\/|\/+$/g, "")
      const moved = [...this.files.keys()].filter((p) => p.startsWith(`${from}/`))
      return { moved: moved.map((p) => (this.mv(p, folder + p.slice(from.length)), folder + p.slice(from.length))) }
    })
  trash = (path: string) => this.request(() => (this.delete(path), { path: `.trash/${path}` }))
}

class Shelf implements Storage {
  [name: string]: unknown
  map = new Map<string, string>()
  full = false
  get length() {
    return this.map.size
  }
  key = (i: number) => [...this.map.keys()][i] ?? null
  getItem = (k: string) => this.map.get(k) ?? null
  setItem = (k: string, v: string) => {
    if (this.full) throw new DOMException("full", "QuotaExceededError")
    this.map.set(k, v)
  }
  removeItem = (k: string) => void this.map.delete(k)
  clear = () => this.map.clear()
}

/** An open note, like the page has it. */
class Editor {
  text: string
  constructor(
    readonly page: Drafts,
    readonly draft: Draft,
  ) {
    this.text = draft.text
    page.attach(draft, this.show)
  }
  show = (text: string) => void (this.text = text)
  type(text: string) {
    this.text += text
    this.page.change(this.draft, this.text, this.show)
  }
  leave() {
    this.page.release(this.draft, this.show)
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

let server: Server
let shelf: Shelf
/** The ids of the pages that are open. */
let ids: Map<Drafts, string>

const open = async (page: Drafts, path: string) => {
  const found = page.get(path)
  if (found) return new Editor(page, found)
  const loading = page.load(path)
  await pass(server.latency)
  return new Editor(page, await loading)
}
const start = () => {
  const id = crypto.randomUUID()
  // A page that is gone sends nothing more.
  const disk = new Proxy(server, { get: (s, name: keyof Server) => (ids.get(page) === id ? s[name] : () => new Promise(() => {})) })
  const page: Drafts = new Drafts(disk, shelf, { id, open: async () => new Set(ids.values()) })
  ids.set(page, id)
  server.pages.push(page)
  page.restore()
  return page
}
/** The page is gone at once, together with everything that it still waits for. */
const close = (page: Drafts) => {
  const kept = page.keep()
  end(page)
  return kept
}
const end = (page: Drafts) => {
  ids.delete(page)
  server.pages = server.pages.filter((p) => p !== page)
  vi.clearAllTimers()
}

beforeEach(() => {
  vi.useFakeTimers()
  server = new Server()
  shelf = new Shelf()
  ids = new Map()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test("text typed offline is saved after its note was left", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  server.offline = true
  a.type(" offline")
  await pass(1000)
  a.leave()
  await pass(1000)
  expect(page.waiting().map((d) => d.path)).toEqual(["a.md"])
  expect((await open(page, "a.md")).text).toBe("start offline")
  server.offline = false
  await pass(6000)
  expect(server.files.get("a.md")).toBe("start offline")
  expect(page.waiting()).toEqual([])
  expect(shelf.length).toBe(0)
})

test("typing while a slow save runs is saved after it", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  server.latency = 3000
  a.type(" one")
  await pass(1000)
  a.type(" two")
  await pass(1000)
  a.type(" three")
  a.leave()
  await pass(20_000)
  expect(server.files.get("a.md")).toBe("start one two three")
  expect(server.most).toBe(1)
  expect(page.get("a.md")).toBeUndefined()
})

test("the event of an own save does not read the note again", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  const { reads } = server
  server.latency = 3000
  a.type(" one")
  await pass(5000)
  a.type(" two")
  await pass(5000)
  expect([statusOf(a.draft), server.files.get("a.md")]).toEqual(["saved", "start one two"])
  expect(server.reads).toBe(reads)
})

test("a save whose answer is lost does not end in a conflict with itself", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  server.loseAnswer = true
  server.pages = []
  a.type(" one")
  await pass(800)
  expect(statusOf(a.draft)).toBe("unsaved")
  a.type(" two")
  await pass(8000)
  expect(server.files.get("a.md")).toBe("start one two")
  expect(statusOf(a.draft)).toBe("saved")
})

test.each([
  ["has added a line", "start mine\ntheirs"],
  ["has taken it back", "start"],
])("a save that arrived while its page closed is not made again after another program %s", async (_, theirs) => {
  server.files.set("a.md", "start")
  let page = start()
  const a = await open(page, "a.md")
  a.type(" mine")
  page.keep()
  // The server has it, but its answer is still on the way.
  await pass(6)
  end(page)
  expect(server.files.get("a.md")).toBe("start mine")
  server.write("a.md", theirs)

  page = start()
  const b = await open(page, "a.md")
  await pass(1000)
  expect(statusOf(b.draft)).toBe("saved")
  expect(b.text).toBe(theirs)
  expect(server.files.get("a.md")).toBe(theirs)
  expect(shelf.length).toBe(0)
  b.type(" more")
  await pass(1000)
  expect(server.files.get("a.md")).toBe(`${theirs} more`)
})

test.each(["is closed", "stays open"])("the last words are sent at once although another note is being saved, and the page %s", async (then) => {
  for (const path of ["a.md", "b.md"]) server.files.set(path, "start")
  let page = start()
  const a = await open(page, "a.md")
  const b = await open(page, "b.md")
  server.latency = 3000
  b.type(" slow")
  await pass(800)
  server.latency = 10
  a.type(" mine")
  page.keep()
  await pass(6)
  expect(server.files.get("a.md")).toBe("start mine")
  if (then === "is closed") {
    end(page)
    page = start()
  }
  await pass(5000)
  const now = await open(page, "a.md")
  expect(statusOf(now.draft)).toBe("saved")
  now.type(" more")
  await pass(1000)
  expect(server.files.get("a.md")).toBe("start mine more")
  expect(server.files.get("b.md")).toBe("start slow")
  expect(shelf.length).toBe(0)
})

test("the text of a closed page that did not arrive is still offered", async () => {
  server.files.set("a.md", "start")
  let page = start()
  const a = await open(page, "a.md")
  server.offline = true
  a.type(" mine")
  close(page)
  await pass(1000)
  server.offline = false
  server.write("a.md", "theirs")

  page = start()
  const b = await open(page, "a.md")
  await pass(1000)
  expect(statusOf(b.draft)).toBe("conflict")
  expect(b.text).toBe("start mine")
  expect(server.files.get("a.md")).toBe("theirs")
})

test.each([
  ["adds a line", "start mine\ntheirs"],
  ["takes it back", "start"],
])("a save whose answer is lost is not made again when another program %s", async (_, theirs) => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  server.loseAnswer = true
  a.type(" mine")
  // The event for this change comes before the page knows that the answer is lost.
  await pass(706)
  expect(server.files.get("a.md")).toBe("start mine")
  server.write("a.md", theirs)
  await pass(6000)
  expect(statusOf(a.draft)).toBe("saved")
  expect(a.text).toBe(theirs)
  expect(server.files.get("a.md")).toBe(theirs)
  a.type(" mine")
  await pass(1000)
  expect(server.files.get("a.md")).toBe(`${theirs} mine`)
})

test("what is typed after a save whose answer is lost is a conflict if another program has changed that save", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  server.loseAnswer = true
  a.type(" mine")
  await pass(706)
  a.type(" more")
  server.write("a.md", "start")
  await pass(6000)
  expect(statusOf(a.draft)).toBe("conflict")
  expect(a.text).toBe("start mine more")
  expect(server.files.get("a.md")).toBe("start")
})

test("a page that wakes up after another one took over its text loses nothing that is typed in it", async () => {
  server.files.set("a.md", "start")
  const asleep = start()
  const a = await open(asleep, "a.md")
  server.offline = true
  a.type(" mine")
  await pass(1000)
  asleep.keep()
  await pass(100)
  const id = ids.get(asleep)!
  // It does not answer the other one and hears nothing.
  ids.delete(asleep)
  server.pages = []
  server.offline = false
  const awake = start()
  const b = await open(awake, "a.md")
  await pass(100)
  expect(server.files.get("a.md")).toBe("start mine")
  b.type(" there")
  await pass(1000)
  b.type(" and there")
  await pass(1000)
  expect(server.files.get("a.md")).toBe("start mine there and there")

  ids.set(asleep, id)
  a.type(" here")
  asleep.event({ type: "reconnect" })
  await pass(20_000)
  expect(a.text).toBe("start mine here")
  expect(statusOf(a.draft)).toBe("conflict")
  asleep.keepMine(a.draft)
  await pass(1000)
  expect(server.files.get("a.md")).toBe("start mine here")
})

test("an edit by another program is not overwritten, and leaving the note keeps both versions", async () => {
  server.files.set("a.md", "start")
  const page = start()
  let a = await open(page, "a.md")
  a.type(" mine")
  server.write("a.md", "start theirs")
  a.leave()
  await pass(3000)
  expect(server.files.get("a.md")).toBe("start theirs")
  expect(page.waiting()).toHaveLength(1)
  a = await open(page, "a.md")
  expect(a.text).toBe("start mine")
  expect(statusOf(a.draft)).toBe("conflict")
  a.type(" more")
  await pass(3000)
  expect(server.files.get("a.md")).toBe("start theirs")
  page.keepMine(a.draft)
  await pass(100)
  expect(server.files.get("a.md")).toBe("start mine more")

  a.type(" again")
  server.write("a.md", "theirs again")
  await pass(3000)
  page.takeTheirs(a.draft)
  await pass(3000)
  expect(a.text).toBe("theirs again")
  expect(server.files.get("a.md")).toBe("theirs again")
  expect(shelf.length).toBe(0)
})

test("an edit by another program appears if nothing was typed, also after a lost connection", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  server.write("a.md", "theirs")
  await pass(100)
  expect(a.text).toBe("theirs")
  server.files.set("a.md", "missed")
  page.event({ type: "reconnect" })
  await pass(100)
  expect(a.text).toBe("missed")
})

test("a page that is closed right after typing hands its text to the next one", async () => {
  server.files.set("a.md", "start")
  let page = start()
  const a = await open(page, "a.md")
  server.latency = 1000
  a.type(" one")
  await pass(900)
  // The save of "one" runs, and it may or may not have reached the disk.
  a.type(" two")
  close(page)
  page = start()
  expect((await open(page, "a.md")).text).toBe("start one two")
  await pass(5000)
  expect(server.files.get("a.md")).toBe("start one two")
  expect(shelf.length).toBe(0)
})

test("text of two closed pages is not lost, nor is an edit made in between", async () => {
  server.files.set("a.md", "start")
  const pages = [start(), start()]
  const editors = [await open(pages[0], "a.md"), await open(pages[1], "a.md")]
  server.offline = true
  editors[0].type(" first")
  editors[1].type(" second")
  pages.forEach(close)
  server.files.set("a.md", "theirs")
  server.offline = false

  let page = start()
  let a = await open(page, "a.md")
  await pass(100)
  expect(a.text).toBe("start first")
  expect(statusOf(a.draft)).toBe("conflict")
  page.keepMine(a.draft)
  await pass(100)
  expect(server.files.get("a.md")).toBe("start first")
  close(page)

  page = start()
  a = await open(page, "a.md")
  await pass(100)
  expect(a.text).toBe("start second")
  expect(statusOf(a.draft)).toBe("conflict")
})

test("a page leaves the text of another one alone while that one is open", async () => {
  server.files.set("a.md", "start")
  const first = start()
  const a = await open(first, "a.md")
  server.offline = true
  a.type(" one")
  await pass(1000)
  const second = start()
  server.offline = false
  const b = await open(second, "a.md")
  expect(b.text).toBe("start")
  // The user takes the words back in the first page, before the second one gets events again.
  server.pages = [first]
  a.text = "start"
  a.type("")
  await pass(6000)
  server.pages.push(second)
  second.event({ type: "reconnect" })
  await pass(6000)
  expect(server.files.get("a.md")).toBe("start")
  expect([a.text, b.text]).toEqual(["start", "start"])

  a.type(" mine")
  server.write("a.md", "theirs")
  await pass(1000)
  const c = await open(start(), "a.md")
  first.takeTheirs(a.draft)
  server.write("a.md", "start")
  await pass(6000)
  expect(server.files.get("a.md")).toBe("start")
  expect(statusOf(c.draft)).toBe("saved")
  expect(shelf.length).toBe(0)
})

test("an open page goes on with the text of one that was closed later, once the server is back", async () => {
  server.files.set("a.md", "start")
  const first = start()
  const a = await open(first, "a.md")
  server.offline = true
  a.type(" one")
  await pass(1000)
  const second = start()
  close(first)
  server.offline = false
  second.event({ type: "reconnect" })
  await pass(1000)
  expect(server.files.get("a.md")).toBe("start one")
  expect(shelf.length).toBe(0)
})

test("text of a closed page can be read without the server", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  server.offline = true
  a.type(" one")
  close(page)
  expect((await open(start(), "a.md")).text).toBe("start one")
})

test("a page says so if the browser cannot keep its text", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  expect(page.keep()).toBe(true)
  a.type(" one")
  shelf.full = true
  server.offline = true
  expect(page.keep()).toBe(false)
  await pass(1000)
  expect(a.draft.notKept).toBe(true)
  shelf.full = false
  await pass(6000)
  expect(a.draft.failed).toBeDefined()
  expect(a.draft.notKept).toBe(false)
})

test("a rename saves first and takes the editor along", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  a.type(" one")
  const done = page.rename("a.md", "b.md")
  await pass(12)
  a.type(" two")
  await pass(2000)
  await done
  a.type(" three")
  await pass(2000)
  expect(a.draft.path).toBe("b.md")
  expect(page.get("b.md")).toBe(a.draft)
  expect([...server.files]).toEqual([["b.md", "start one two three"]])
})

test("a rename that changes links in the note itself does not end in a conflict", async () => {
  server.files.set("x/a.md", "[[x/a]]")
  server.relink = (_, to) => `[[${to.replace(".md", "")}]]`
  const page = start()
  const a = await open(page, "x/a.md")
  void page.rename("x/a.md", "x/b.md")
  await pass(1000)
  expect(a.text).toBe("[[x/b]]")
  a.type(" one")
  void page.renameFolder("x", "./y/")
  await pass(1000)
  a.type(" two")
  await pass(1000)
  expect(statusOf(a.draft)).toBe("saved")
  expect(server.files.get("y/b.md")).toBe("[[y/b]] two")
})

test("a rename that changes links in another open note keeps what was typed there", async () => {
  server.files.set("a.md", "")
  server.files.set("b.md", "[[a]]")
  const page = start()
  const b = await open(page, "b.md")
  b.type(" one")
  const { rename } = server
  server.rename = async (from, to) => {
    const r = await rename(from, to)
    server.write("b.md", server.files.get("b.md")!.replace("[[a]]", "[[c]]"))
    return r
  }
  void page.rename("a.md", "c.md")
  await pass(1000)
  expect(statusOf(b.draft)).toBe("saved")
  expect([b.text, server.files.get("b.md")]).toEqual(["[[c]] one", "[[c]] one"])
})

test("an event of an own save that comes late changes nothing", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  server.pages = []
  a.type(" one")
  await pass(1000)
  a.type(" two")
  page.event({ type: "file", path: "a.md", hash: hashOf("start one") })
  await pass(1000)
  page.event({ type: "file", path: "a.md", hash: hashOf("start one") })
  await pass(1000)
  expect(statusOf(a.draft)).toBe("saved")
  expect([a.text, server.files.get("a.md")]).toEqual(["start one two", "start one two"])
})

test("a conflict ends when the other program takes its change back", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  for (const change of [() => server.write("a.md", "theirs"), () => server.delete("a.md")]) {
    const before = a.text
    a.type(" mine")
    change()
    await pass(2000)
    expect(statusOf(a.draft)).toBe("conflict")
    server.write("a.md", before)
    await pass(2000)
    expect(statusOf(a.draft)).toBe("saved")
    expect(server.files.get("a.md")).toBe(`${before} mine`)
  }
})

test("a moved note does not take the place of another open one", async () => {
  server.files.set("a.md", "start")
  server.files.set("b.md", "other")
  const page = start()
  const a = await open(page, "a.md")
  const b = await open(page, "b.md")
  a.type(" one")
  b.type(" two")
  server.mv("a.md", "b.md")
  await pass(3000)
  expect([a, b].map((e) => page.get(e.draft.path) === e.draft)).toEqual([true, true])
  expect([a, b].map((e) => statusOf(e.draft))).toEqual(["conflict", "conflict"])
  expect([a, b].map((e) => e.text)).toEqual(["start one", "other two"])
})

test("a note with a conflict is renamed only after the choice", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  a.type(" mine")
  server.write("a.md", "theirs")
  await pass(1000)
  void page.rename("a.md", "b.md")
  await pass(2000)
  expect([...server.files]).toEqual([["a.md", "theirs"]])
  expect(statusOf(a.draft)).toBe("conflict")
  page.keepMine(a.draft)
  void page.rename("a.md", "b.md")
  await pass(2000)
  expect([...server.files]).toEqual([["b.md", "start mine"]])
})

test("a folder rename saves all its notes first and moves each to its own place", async () => {
  const paths = ["x/n.md", "x/x/n.md", "xy/n.md", "y/n.md"]
  for (const p of paths) server.files.set(p, p)
  const page = start()
  const editors: Editor[] = []
  for (const p of paths) editors.push(await open(page, p))
  for (const e of editors) e.type(" typed")
  void page.renameFolder("x", "z")
  await pass(2000)
  expect(editors.map((e) => e.draft.path)).toEqual(["z/n.md", "z/x/n.md", "xy/n.md", "y/n.md"])
  for (const e of editors) e.type(" more")
  await pass(2000)
  expect(Object.fromEntries(server.files)).toEqual({ "z/n.md": "x/n.md typed more", "z/x/n.md": "x/x/n.md typed more", "xy/n.md": "xy/n.md typed more", "y/n.md": "y/n.md typed more" })
})

test("a folder rename does not give the text of a deleted note to another one", async () => {
  server.files.set("x/course.md", "start")
  server.files.set("x/lab/course.md", "lab")
  const page = start()
  const a = await open(page, "x/course.md")
  a.type(" one")
  server.delete("x/course.md")
  await pass(2000)
  void page.renameFolder("x", "y/")
  await pass(2000)
  page.keepMine(a.draft)
  await pass(1000)
  expect(Object.fromEntries(server.files)).toEqual({ "y/lab/course.md": "lab", "x/course.md": "start one" })
})

test.each<[string, (page: Drafts) => Promise<unknown>]>([
  ["rename", (page: Drafts) => page.rename("a.md", "c.md")],
  ["folder rename", (page: Drafts) => page.renameFolder("x", "y")],
  ["deletion", (page: Drafts) => page.trash("a.md")],
])("a %s without an answer does not hold up other notes for ever", async (_, request) => {
  let saved = ""
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const limit = new AbortController()
    setTimeout(() => limit.abort(), ms)
    return limit.signal
  })
  const answer = (body: unknown) => ({ ok: true, json: async () => body }) as Response
  vi.stubGlobal("fetch", async (_url: string, { method, body, signal }: RequestInit) => {
    if (method === "GET") return answer({ content: "start", hash: "1" })
    if (method !== "PUT") return new Promise((_, fail) => signal?.addEventListener("abort", () => fail(signal.reason)))
    saved = (JSON.parse(body as string) as { content: string }).content
    return answer({ hash: "2" })
  })
  const page = new Drafts(api, shelf, { id: "page", open: async () => new Set() })
  const b = await open(page, "b.md")
  const failed = vi.fn()
  request(page).catch(failed)
  await pass(1)
  b.type(" one")
  await pass(130_000)
  expect(saved).toBe("start one")
  expect(failed).toHaveBeenCalled()
})

test("a note that is moved elsewhere takes its unsaved text along", async () => {
  server.files.set("a.md", "start")
  server.files.set("same.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  a.type(" one")
  server.mv("a.md", "sub/a.md")
  await pass(2000)
  expect(a.draft.path).toBe("sub/a.md")
  expect(server.files.get("sub/a.md")).toBe("start one")

  // Another program can move a file so that the new place is seen some time after the old one is gone.
  a.type(" two")
  server.delete("sub/a.md")
  await pass(300)
  server.write("b.md", "start one")
  await pass(2000)
  expect(a.draft.path).toBe("b.md")
  expect(Object.fromEntries(server.files)).toEqual({ "same.md": "start", "b.md": "start one two" })
})

test("the text of a note that was deleted elsewhere can be kept", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  a.type(" one")
  server.delete("a.md")
  await pass(2000)
  expect(a.draft.theirs?.hash).toBeNull()
  expect(server.files.size).toBe(0)
  page.keepMine(a.draft)
  await pass(100)
  expect(server.files.get("a.md")).toBe("start one")

  // This time only the answer to the save says that the note is gone.
  a.type(" two")
  server.files.delete("a.md")
  await pass(2000)
  expect(a.draft.theirs?.hash).toBeNull()
  page.keepMine(a.draft)
  await pass(100)
  expect(server.files.get("a.md")).toBe("start one two")
  server.delete("a.md")
  await pass(2000)
  expect(a.draft.missing).toBe(true)
})

test("nothing asks for a note after it was deleted, and its last words can bring it back", async () => {
  server.files.set("a.md", "one")
  const page = start()
  const a = await open(page, "a.md")
  a.type(" two")
  const file = vi.spyOn(server, "file")
  const trashed = page.trash("a.md")
  await pass(2000)
  expect((await trashed).content).toBe("one two")
  expect(file).toHaveBeenCalledTimes(1)
  // Another program deletes a note that is open: that still has to be looked at.
  server.files.set("b.md", "b")
  const b = await open(page, "b.md")
  server.delete("b.md")
  await pass(2000)
  expect(b.draft.missing).toBe(true)
})

test("a deleted note has the last words in the trash and is not written again", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  const saved: string[] = []
  const save = server.save
  server.save = (path, content, base) => (saved.push(content), save(path, content, base))
  a.type(" one")
  void page.trash("a.md")
  a.leave()
  await pass(10_000)
  expect(saved).toEqual(["start one"])
  expect(server.files.size).toBe(0)
  expect(page.waiting()).toEqual([])
})

test("a note that is deleted in a conflict leaves nothing behind", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const a = await open(page, "a.md")
  a.type(" mine")
  server.write("a.md", "theirs")
  await pass(1000)
  void page.trash("a.md")
  await pass(2000)
  expect(server.files.size).toBe(0)
  expect(a.draft.missing).toBe(true)
  expect(statusOf(a.draft)).toBe("saved")
  expect(shelf.length).toBe(0)
})

test("a note that is deleted in a conflict or offline comes back as it was typed", async () => {
  server.files.set("a.md", "start\r\n")
  const page = start()
  const a = await open(page, "a.md")
  a.type("mine\n")
  server.write("a.md", "theirs\r\n")
  await pass(1000)
  expect(statusOf(a.draft)).toBe("conflict")
  const trashed = page.trash("a.md")
  await pass(2000)
  expect((await trashed).content).toBe("start\r\nmine\r\n")
  // A note that cannot be saved, for another reason than a conflict.
  server.files.set("b.md", "b")
  const b = await open(page, "b.md")
  server.save = () => Promise.reject(new Error("disk full"))
  b.type(" typed")
  await pass(1000)
  const gone = page.trash("b.md")
  await pass(2000)
  expect((await gone).content).toBe("b typed")
})

test("a moved note and a new one with its old name are both kept", async () => {
  server.files.set("a.md", "start")
  let page = start()
  const a = await open(page, "a.md")
  a.type(" mine")
  server.write("a.md", "theirs")
  await pass(1000)
  server.mv("a.md", "b.md")
  await pass(2000)
  server.files.set("a.md", "new")
  const b = await open(page, "a.md")
  b.type(" words")
  close(page)
  page = start()
  expect([(await open(page, "a.md")).text, (await open(page, "b.md")).text]).toEqual(["new words", "start mine"])
})

test("a note in both panes is one text", async () => {
  server.files.set("a.md", "start")
  const page = start()
  const left = await open(page, "a.md")
  const right = await open(page, "a.md")
  left.type(" left")
  right.type(" right")
  left.leave()
  right.type(" more")
  await pass(2000)
  expect(server.files.get("a.md")).toBe("start left right more")
  expect(statusOf(right.draft)).toBe("saved")
})

test("typing changes no other line break, also on the page after a closed one", async () => {
  server.files.set("a.md", "one\r\ntwo\nthree\r\n")
  const first = start()
  const a = await open(first, "a.md")
  expect(a.text).toBe("one\ntwo\nthree\n")
  a.type("four\n")
  await pass(1000)
  expect(server.files.get("a.md")).toBe("one\r\ntwo\nthree\r\nfour\r\n")
  expect(statusOf(a.draft)).toBe("saved")
  server.offline = true
  a.type("five")
  close(first)
  server.offline = false
  start()
  await pass(1000)
  expect(server.files.get("a.md")).toBe("one\r\ntwo\nthree\r\nfour\r\nfive")
})

test("the title in a note follows its new name, and only the title", async () => {
  server.files.set("a.md", '---\ntitle: "Old"\n---\n# Old\n\n---\ntitle: Old\n---\n\n# Old\n')
  server.files.set("b.md", "# Something else\n\nOld\n")
  const page = start()
  const editor = await open(page, "a.md")
  for (const path of ["a.md", "b.md"]) {
    const done = page.retitle(path, "Old", "New: one")
    await pass(3000)
    await done
  }
  expect(server.files.get("a.md")).toBe('---\ntitle: "New: one"\n---\n# New: one\n\n---\ntitle: Old\n---\n\n# Old\n')
  expect(editor.text).toBe(server.files.get("a.md"))
  expect(server.files.get("b.md")).toBe("# Something else\n\nOld\n")
})

test("a title that is typed letter by letter arrives whole", async () => {
  for (const [head, typed] of [["---\ntitle: Old\n---\n# Old\n", 'Satz "von" $\\alpha$'], ["# Old ^g-abc123\n", "New"], ["```\n# Old\n```\n\n#\tOld\n", "New"], ["# Old\n", "x ^2 y"]]) {
    server.files.set("a.md", head)
    const page = start()
    const editor = await open(page, "a.md")
    let from = "Old"
    for (const to of ["", ...Array.from(typed, (_, i) => typed.slice(0, i + 1).trim())]) {
      void page.retitle("a.md", from, to)
      from = to
    }
    await pass(1000)
    expect(parseNote("a.md", server.files.get("a.md")!).title).toBe(typed)
    expect(server.files.get("a.md")!.includes("^g-abc123")).toBe(head.includes("^g-abc123"))
    editor.leave()
    await pass(1000)
  }
})

test("text that an older version of the app kept is not lost", async () => {
  server.files.set("Bio/a.b.md", "one\r\ntwo\r\n")
  server.files.set("c.md", "theirs")
  shelf.setItem("fermate.draft.Bio/a.b.md", JSON.stringify({ content: "one\r\ntwo\r\nthree\r\n", hash: hashOf("one\r\ntwo\r\n") }))
  shelf.setItem("fermate.draft.c.md", JSON.stringify({ content: "mine", hash: hashOf("before") }))
  const page = start()
  await pass(1000)
  expect(server.files.get("Bio/a.b.md")).toBe("one\r\ntwo\r\nthree\r\n")
  expect(server.files.get("c.md")).toBe("theirs")
  expect(page.waiting().map((d) => [d.path, d.text, statusOf(d)])).toEqual([["c.md", "mine", "conflict"]])
  expect([...shelf.map.keys()].filter((k) => k.endsWith(".md"))).toEqual([])
})
