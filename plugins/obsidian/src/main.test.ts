import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Vault } from "@fermate/core/node"
import { expect, it, onTestFinished, vi } from "vitest"

type Press = (e: { repeat: boolean; target: { closest: () => unknown } }) => unknown

const { El, dialog, notices, other } = vi.hoisted(() => {
  class El {
    children: El[] = []
    onclick = () => {}
    constructor(
      public tag = "div",
      public text = "",
    ) {}
    addClass() {}
    empty() {
      this.children = []
    }
    createEl(tag: string, options?: { text?: string }) {
      const el = new El(tag, options?.text)
      this.children.push(el)
      return el
    }
    createDiv = (options?: { text?: string }) => this.createEl("div", options)
    createSpan = (options?: { text?: string }) => this.createEl("span", options)
    all(): string {
      return [this.text, ...this.children.map((el) => el.all())].filter(Boolean).join("\n")
    }
    button(label: string): El | undefined {
      if (this.tag === "button" && [this.text, this.children[0]?.text].includes(label)) return this
      return this.children.map((el) => el.button(label)).find(Boolean)
    }
  }
  return { El, dialog: { content: new El(), keys: new Map<string, Press>() }, notices: [] as string[], other: { plugin: "" } }
})

vi.mock("obsidian", () => {
  class TFile {
    constructor(public path: string) {}
  }
  class Plugin {
    constructor(public app: unknown) {}
    addStatusBarItem() {
      const el = { text: "", setText: (t: string) => (el.text = t), addClass() {}, onClickEvent() {}, toggleClass() {}, setAttr() {} }
      return el
    }
    addRibbonIcon() {}
    addCommand() {}
    registerEditorExtension() {}
    registerMarkdownPostProcessor() {}
    registerEvent() {}
    registerInterval() {}
  }
  class Modal {
    modalEl = new El()
    contentEl = new El()
    keys = new Map<string, Press>()
    scope = { register: (_: unknown, key: string, press: Press) => this.keys.set(key, press) }
    onOpen() {}
    open() {
      dialog.content = this.contentEl
      dialog.keys = this.keys
      this.onOpen()
    }
  }
  class Component {
    load() {}
  }
  class MarkdownView {}
  class Notice {
    constructor(message: string) {
      notices.push(message)
    }
  }
  const render = async (_: unknown, markdown: string, el: InstanceType<typeof El>) => {
    await new Promise((resolve) => setTimeout(resolve, 2))
    el.text = markdown
    if (other.plugin === "fails") throw new Error("Another plugin")
    if (other.plugin === "never ends") await new Promise(() => {})
  }
  return { TFile, Plugin, Modal, Component, MarkdownView, MarkdownRenderer: { render }, Notice, debounce: (f: () => void) => f }
})

const { MarkdownView, TFile } = await import("obsidian")
const { default: FermatePlugin } = await import("./main")

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function fakeApp(files: Record<string, string | Buffer>, hidden = new Map<string, string>()) {
  const vault = {
    getMarkdownFiles: () => Object.keys(files).map((p) => new (TFile as unknown as new (p: string) => object)(p)),
    getAbstractFileByPath: (p: string) => (p in files ? new (TFile as unknown as new (p: string) => object)(p) : null),
    cachedRead: async (f: { path: string }) => String(files[f.path]),
    readBinary: async (f: { path: string }) => Buffer.from(files[f.path] as string),
    process: async (f: { path: string }, fn: (s: string) => string) => (files[f.path] = fn(String(files[f.path]))),
    on: () => ({}),
    adapter: {
      exists: async (p: string) => [...hidden.keys()].some((path) => path === p || path.startsWith(`${p}/`)),
      read: async (p: string) => hidden.get(p)!,
      write: async (p: string, d: string) => void hidden.set(p, d),
      append: async (p: string, d: string) => void hidden.set(p, (hidden.get(p) ?? "") + d),
      mkdir: async () => {},
      list: async () => ({ files: [...hidden.keys()], folders: [] }),
      stat: async (p: string) => ({ type: "file", ctime: 0, mtime: 0, size: hidden.get(p)!.length }),
    },
  }
  const views: { view: unknown }[] = []
  return { app: { vault, workspace: { onLayoutReady: (f: () => void) => f(), getLeavesOfType: () => views } }, files, hidden, vault, views }
}

/** A note in an editor, which had `data` when it was opened and has `text` by now. */
const editor = (path: string, data: string, text: string, save: () => Promise<void>) => ({ view: Object.assign(new (MarkdownView as unknown as new () => object)(), { file: { path }, data, getViewData: () => text, save }) })

const LOG = ".fermate/reviews.jsonl"
const TWO = "- Nucleus >> DNA ^g-aaaaaa\n- Ribosome >> Protein ^g-bbbbbb\n"
const review = (id: string, key: string, rating = 3) => `${JSON.stringify({ id, key, rating, ts: new Date().toISOString() })}\n`

/** Opens the review of a vault with these notes. */
async function openReview(notes: Record<string, string | Buffer>, isRead = true) {
  notices.length = 0
  const fake = fakeApp(notes)
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(fake.app)
  plugin.status = plugin.addStatusBarItem() as never
  if (isRead) await plugin.refresh()
  plugin.openReview()
  const log = () => (fake.hidden.get(LOG) ?? "").split("\n").filter(Boolean).map((line) => JSON.parse(line))
  const ratings = () => log().map((e) => (e.undo ? `undo ${log().find((x) => x.id === e.undo).key}` : `${e.key} ${e.rating}`))
  return { ...fake, plugin, ratings }
}
const shows = (text: string) => vi.waitFor(() => expect(dialog.content.all()).toContain(text), 3000)
const press = (key: string, { repeat = false, button = undefined as unknown } = {}) => dialog.keys.get(key)!({ repeat, target: { closest: () => button } })
async function reveal(question: string) {
  await shows(question)
  await shows("Show answer")
  press(" ")
  await shows("4 Easy")
}

/** Grades the first card in the dialog. In how many minutes was it to be due, and in how many is it? */
async function gradeInDialog(plugin: InstanceType<typeof FermatePlugin>, label: string) {
  const button = (text: string) => vi.waitFor(() => dialog.content.button(text) ?? expect.fail(`No button ${text}`))
  const { key } = plugin.queue()[0]
  const reviews = plugin.states.get(key)?.history.length ?? 0
  plugin.openReview()
  ;(await button("Show answer (Space)")).onclick()
  const grade = await button(label)
  const shown = grade.children[1].text
  await pause(450)
  grade.onclick()
  await vi.waitFor(() => expect(plugin.states.get(key)?.history).toHaveLength(reviews + 1))
  return { shown, minutes: (plugin.states.get(key)!.card.due.getTime() - Date.now()) / 60_000 }
}

it("counts due cards, writes ids on first review and logs undo", async () => {
  const { app, files, hidden } = fakeApp({
    "Bio/course.md": "---\ntitle: Biology\nexam: 2030-01-01\n---\n# Biology\n",
    "Bio/Cells.md": "# Cells\n\n- Mitochondria >> powerhouse\n- Nucleus :: holds the DNA\n",
  })
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(app)
  plugin.status = plugin.addStatusBarItem() as never
  await plugin.refresh()
  expect(plugin.courses.map((c) => c.title)).toEqual(["Biology"])
  expect(plugin.queue()).toHaveLength(3)

  await plugin.grade(plugin.queue()[0], 4, 1200)
  const id = /\^(g-[a-z0-9]{6})/.exec(String(files["Bio/Cells.md"]))![1]
  expect(files["Bio/Cells.md"]).toBe(`# Cells\n\n- Mitochondria >> powerhouse ^${id}\n- Nucleus :: holds the DNA\n`)
  expect(JSON.parse(hidden.get(".fermate/reviews.jsonl")!.trim()).key).toBe(`${id}:f`)
  expect(plugin.queue()).toHaveLength(2)

  expect(await plugin.undo()).toBe(`${id}:f`)
  expect(plugin.states.get(`${id}:f`)).toBeUndefined()
  expect(plugin.queue()).toHaveLength(3)
})

it("does not grade a card whose id would garble a note in another encoding", async () => {
  const latin1 = Buffer.from("- Größe >> Maß\n", "latin1")
  const { app, files, hidden } = fakeApp({ "Alt.md": latin1 })
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(app)
  plugin.status = plugin.addStatusBarItem() as never
  await plugin.refresh()
  await expect(plugin.grade(plugin.queue()[0], 3, 1200)).rejects.toThrow("Alt.md is not valid UTF-8")
  expect(files["Alt.md"]).toBe(latin1)
  expect(hidden.size).toBe(0)
})

it("keeps the next review when a crash left half a line", async () => {
  const { app, hidden } = fakeApp({ "Bio.md": "- Nucleus >> DNA ^g-aaaaaa\n" })
  hidden.set(".fermate/reviews.jsonl", '{"id":"torn","key":"g-aa')
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(app)
  plugin.status = plugin.addStatusBarItem() as never
  await plugin.refresh()
  await plugin.grade(plugin.queue()[0], 4, 1200)
  expect(plugin.states.get("g-aaaaaa:f")?.history).toHaveLength(1)
})

it("counts the reviews in a conflict copy once and undoes its own", async () => {
  const { app, hidden } = fakeApp({ "Bio.md": "- Nucleus >> DNA ^g-aaaaaa\n" })
  const review = (id: string, day: number) => `${JSON.stringify({ id, key: "g-aaaaaa:f", rating: 3, ts: `2026-10-0${day}T08:00:00Z` })}\n`
  const copy = review("shared", 1) + review("phone", 3)
  hidden.set(".fermate/reviews.jsonl", review("shared", 1) + review("laptop", 2))
  hidden.set(".fermate/reviews.sync-conflict-20261003-120000-ABCDEFG.jsonl", copy)
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(app)
  plugin.status = plugin.addStatusBarItem() as never
  await plugin.refresh()
  const history = () => plugin.states.get("g-aaaaaa:f")?.history.map((h) => h.id)
  expect(history()).toEqual(["shared", "laptop", "phone"])
  await plugin.undo()
  expect(history()).toEqual(["shared", "phone"])
  expect(hidden.get(".fermate/reviews.sync-conflict-20261003-120000-ABCDEFG.jsonl")).toBe(copy)
})

it("makes a card due when the button said, also after a clock that was ahead", async () => {
  vi.setSystemTime(new Date("2026-10-19T10:02:00Z"))
  onTestFinished(() => void vi.useRealTimers())
  const { app, hidden } = fakeApp({ "Bio.md": "- Nucleus >> DNA ^g-aaaaaa\n" })
  // The phone is five minutes ahead.
  hidden.set(".fermate/reviews.jsonl", `${JSON.stringify({ id: "phone", key: "g-aaaaaa:f", rating: 1, ts: "2026-10-19T10:05:00Z" })}\n`)
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(app)
  plugin.status = plugin.addStatusBarItem() as never
  await plugin.refresh()
  const { shown, minutes } = await gradeInDialog(plugin, "3 Good")
  expect(shown).toBe(`${minutes}m`)
})

it("shows the interval that a copied note in another course gets", async () => {
  vi.setSystemTime(new Date(2026, 9, 19, 12))
  onTestFinished(() => void vi.useRealTimers())
  const note = "- Nucleus >> DNA ^g-aaaaaa\n"
  const { app } = fakeApp({ "Exam/course.md": "---\nexam: 2026-10-22\n---\n", "Exam/Cells.md": note, "Bio/course.md": "", "Bio/Cells.md": note })
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(app)
  plugin.status = plugin.addStatusBarItem() as never
  await plugin.refresh()
  const { shown, minutes } = await gradeInDialog(plugin, "4 Easy")
  expect(shown).toBe(`${Math.round(minutes / 1440)}d`)
  // The first note counts, and its course has no exam.
  expect(minutes).toBeGreaterThan(3 * 1440)
})

it("schedules 100,000 reviews of 30,000 cards in seconds", async () => {
  const note = (n: number) => Array.from({ length: 300 }, (_, i) => `- a${i} >> b ^g-${n * 300 + i}\n`).join("")
  const { app, hidden } = fakeApp(Object.fromEntries(Array.from({ length: 100 }, (_, n) => [`Bio ${n}.md`, note(n)])))
  // The last cards take the longest to find.
  const review = (_: unknown, i: number) => `${JSON.stringify({ id: `r${i}`, key: `g-${29_000 + (i % 1000)}:f`, rating: 3, ts: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString() })}\n`
  hidden.set(".fermate/reviews.jsonl", Array.from({ length: 100_000 }, review).join(""))
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(app)
  plugin.status = plugin.addStatusBarItem() as never
  const start = performance.now()
  await plugin.refresh()
  expect(plugin.states.size).toBe(1000)
  expect(performance.now() - start).toBeLessThan(4000)
}, 60_000)

it("goes on with the log of a vault from when Fermate was called Gyrus", async () => {
  const log = ".gyrus/reviews.jsonl"
  const { app, hidden } = fakeApp({ "a.md": "- Q >> A ^g-aaaaaa\n" }, new Map([[log, '{"id":"1","key":"g-aaaaaa:f","rating":3,"ts":"2026-01-01T08:00:00Z"}\n']]))
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(app)
  plugin.status = plugin.addStatusBarItem() as never
  await plugin.refresh()
  await plugin.grade(plugin.queue()[0], 3, 1200)
  expect(plugin.states.get("g-aaaaaa:f")!.history).toHaveLength(2)
  expect([...hidden.keys()]).toEqual([log])
})

it("asks the same cards in the same order as the web app", async () => {
  const copied = "- a >> 1 ^g-aaaaaa\n- b >> 2 ^g-bbbbbb\n"
  const dir = mkdtempSync(join(tmpdir(), "fermate-plugin-"))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  cpSync(join(import.meta.dirname, "../../../demo-vault"), dir, { recursive: true })
  const notes = { "Bio/course.md": "---\nnew_per_day: 3\nexam: 2100-01-01\n...\n", "Bio/Cells.md": copied, "Bio/Cells 2.md": copied, "Bio/\u00e4hnlich.md": "- u >> 5\n", "Bio/Zebra.md": "- z >> 4\n", "Old/Cells.md": copied }
  for (const [path, text] of Object.entries(notes)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  const vault = await Vault.open(dir, { watch: false })
  onTestFinished(() => vault.close())
  const paths = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((p) => p.endsWith(".md")).sort().reverse()
  const { app, hidden } = fakeApp(Object.fromEntries(paths.map((p) => [p, readFileSync(join(dir, p), "utf8")])))
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(app)
  plugin.status = plugin.addStatusBarItem() as never
  const expectSame = async () => {
    await plugin.refresh()
    expect(plugin.queue().map((c) => c.key)).toEqual(vault.queue().map((c) => c.key))
    expect(plugin.queue("Bio").map((c) => c.key)).toEqual(vault.queue({ course: "Bio" }).map((c) => c.key))
  }
  await expectSame()
  await vault.grade("g-aaaaaa:f", 1)
  hidden.set(LOG, readFileSync(join(dir, LOG), "utf8"))
  await expectSame()
})

it("counts one press of a grade once and takes the next keys for the next card", async () => {
  const { ratings } = await openReview({ "Bio.md": TWO })
  await reveal("Nucleus")
  for (const key of ["1", "1", " ", "3"]) press(key)
  await shows("Protein")
  await pause(50)
  expect(ratings()).toEqual(["g-aaaaaa:f 1"])
})

it("takes a key that is held down for one press", async () => {
  const { ratings } = await openReview({ "Bio.md": TWO })
  await reveal("Nucleus")
  for (let i = 0; i < 5; i++) {
    press(" ", { repeat: true })
    await pause(10)
  }
  expect(ratings()).toEqual([])
})

it("leaves Enter to the button that has the focus", async () => {
  const { ratings } = await openReview({ "Bio.md": TWO })
  await reveal("Nucleus")
  expect(press("Enter", { button: dialog.content.button("1 Again") })).not.toBe(false)
  await pause(30)
  expect(ratings()).toEqual([])
})

it("does not take the second tap on Show answer for a grade", async () => {
  const { ratings } = await openReview({ "Bio.md": TWO })
  await shows("Show answer")
  dialog.content.button("Show answer (Space)")!.onclick()
  await shows("4 Easy")
  dialog.content.button("1 Again")!.onclick()
  await pause(30)
  expect(ratings()).toEqual([])
})

it.each(["fails", "never ends"])("goes on when another plugin that draws the cards %s", async (how) => {
  other.plugin = how
  onTestFinished(() => void (other.plugin = ""))
  const { ratings } = await openReview({ "Bio.md": TWO })
  await reveal("Nucleus")
  press("3")
  await shows("Ribosome")
  expect(ratings()).toEqual(["g-aaaaaa:f 3"])
})

it("undoes only grades of this review, also one that is still being saved", async () => {
  const { hidden, plugin, ratings } = await openReview({ "Bio.md": TWO })
  hidden.set(LOG, review("phone", "g-aaaaaa:f", 4))
  await plugin.refresh()
  plugin.openReview()
  await shows("Ribosome")
  press("u")
  await reveal("Ribosome")
  press("4")
  press("u")
  await vi.waitFor(() => expect(ratings()).toHaveLength(3))
  press("u")
  await pause(50)
  expect(ratings()).toEqual(["g-aaaaaa:f 4", "g-bbbbbb:f 4", "undo g-bbbbbb:f"])
  await shows("Ribosome")
})

it("has the due cards when the review is opened before the notes are read", async () => {
  await openReview({ "Bio.md": TWO }, false)
  await shows("Nucleus")
})

it("counts a grade once when a sync deletes a note while it is saved", async () => {
  const { files, vault, ratings } = await openReview({ "Bio.md": TWO, "Old.md": "Old\n" })
  await reveal("Nucleus")
  const read = vault.cachedRead
  vault.cachedRead = async (f) => {
    delete files["Old.md"]
    if (!(f.path in files)) throw new Error(`ENOENT: ${f.path}`)
    return read(f)
  }
  press("3")
  await reveal("Ribosome")
  press("3")
  await vi.waitFor(() => expect(ratings()).toEqual(["g-aaaaaa:f 3", "g-bbbbbb:f 3"]))
  expect(notices).toEqual([])
})

it("does not count a card again that another program has graded since it was shown", async () => {
  const { files, hidden, ratings } = await openReview({ "Bio.md": "- Nucleus >> DNA\n- Ribosome >> Protein ^g-bbbbbb\n" })
  await reveal("Nucleus")
  files["Bio.md"] = TWO
  hidden.set(LOG, review("web", "g-aaaaaa:f", 1))
  press("3")
  await reveal("Ribosome")
  expect(notices).toEqual(["This card was already graded elsewhere"])
  hidden.set(LOG, hidden.get(LOG)! + review("web 2", "g-bbbbbb:f", 1))
  press("3")
  await vi.waitFor(() => expect(notices).toHaveLength(2))
  expect(ratings()).toEqual(["g-aaaaaa:f 1", "g-bbbbbb:f 1"])
})

it("grades a card that got its id from another program since it was shown", async () => {
  const { files, ratings } = await openReview({ "Bio.md": "- Nucleus >> DNA\n" })
  await reveal("Nucleus")
  files["Bio.md"] = "New above\n\n- Nucleus >> DNA ^g-aaaaaa\n"
  press("3")
  await vi.waitFor(() => expect(ratings()).toEqual(["g-aaaaaa:f 3"]))
  expect(files["Bio.md"]).toBe("New above\n\n- Nucleus >> DNA ^g-aaaaaa\n")
})

it("goes on with the others when a card changed or its note cannot take an id", async () => {
  const { files, ratings } = await openReview({ "Alt.md": Buffer.from("- Gr\u00f6\u00dfe >> Ma\u00df\n", "latin1"), "Bio.md": "- Nucleos >> DNA\n- Ribosome >> Protein ^g-bbbbbb\n" })
  await reveal("Gr")
  press("3")
  await reveal("Nucleos")
  files["Bio.md"] = TWO
  press("3")
  await reveal("Nucleus")
  press("3")
  await shows("Ribosome")
  expect(ratings()).toEqual(["g-aaaaaa:f 3"])
})

it("saves what is typed into the open note before a card gets its id", async () => {
  const { files, views } = await openReview({ "Bio.md": "- Nucleus >> DNA\n" })
  await reveal("Nucleus")
  const typed = "- Nucleus >> DNA and more\n"
  views.push(editor("Bio.md", "- Nucleus >> DNA\n", typed, async () => void (files["Bio.md"] = typed)))
  press("3")
  await vi.waitFor(() => expect(notices).toHaveLength(1))
  await reveal("Nucleus")
  await shows("and more")
  press("3")
  await vi.waitFor(() => expect(files["Bio.md"]).toMatch(/^- Nucleus >> DNA and more \^g-\w{6}\n$/))
})

it("grades new cards while another open note cannot be saved", async () => {
  const { files, plugin, ratings, views } = await openReview({ "Locked.md": "Text\n" })
  views.push(editor("Locked.md", "Text\n", "Text and more\n", async () => Promise.reject(new Error("EACCES"))))
  files["Bio.md"] = "- Nucleus >> DNA\n"
  plugin.openReview()
  await reveal("Nucleus")
  press("3")
  await vi.waitFor(() => expect(ratings()).toHaveLength(1))
  expect(notices).toEqual([])
})

it("keeps the line endings of a note that is open and was not changed", async () => {
  const text = "# Bio\r\n\r\n- Nucleus >> DNA\r\n"
  const { files, plugin, ratings, views } = await openReview({ "Bio.md": text })
  const shown = text.replaceAll("\r", "")
  views.push(editor("Bio.md", text, shown, async () => void (files["Bio.md"] = shown)))
  plugin.openReview()
  await reveal("Nucleus")
  press("3")
  await vi.waitFor(() => expect(ratings()).toHaveLength(1))
  expect(String(files["Bio.md"]).replace(/ \^g-\w{6}/, "")).toBe(text)
})

it("gives no card the id of another one", async () => {
  const { app, files } = fakeApp({ "Bio.md": "- Nucleus >> DNA\n", "Old.md": "- a >> b ^g-000000\n" })
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(app)
  plugin.status = plugin.addStatusBarItem() as never
  await plugin.refresh()
  const random = vi.spyOn(crypto, "getRandomValues").mockImplementationOnce((bytes) => bytes)
  onTestFinished(() => random.mockRestore())
  await plugin.grade(plugin.cards.find((c) => c.path === "Bio.md")!, 3, 1200)
  expect(files["Bio.md"]).toMatch(/^- Nucleus >> DNA \^g-(?!000000)\w{6}\n$/)
})

it("keeps the reviews of a log that another program starts at the same time", async () => {
  const { app, hidden } = fakeApp({ "Bio.md": TWO })
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(app)
  plugin.status = plugin.addStatusBarItem() as never
  await plugin.refresh()
  const { exists } = app.vault.adapter
  app.vault.adapter.exists = async (p) => {
    const found = await exists(p)
    if (p === LOG && !found) hidden.set(LOG, review("web", "g-bbbbbb:f"))
    return found
  }
  await plugin.log(JSON.parse(review("own", "g-aaaaaa:f")))
  await plugin.refresh()
  expect([...plugin.states.keys()].sort()).toEqual(["g-aaaaaa:f", "g-bbbbbb:f"])
})

it("counts reviews of other programs that Obsidian does not report", async () => {
  const { app, hidden } = fakeApp({ "Bio.md": TWO })
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(app)
  let minute = () => {}
  vi.stubGlobal("window", { setInterval: (f: () => void) => (minute = f) })
  onTestFinished(() => void vi.unstubAllGlobals())
  await plugin.onload()
  const shown = (text: string) => vi.waitFor(() => expect((plugin.status as unknown as { text: string }).text).toBe(text))
  await shown("2 due")
  hidden.set(LOG, review("web", "g-aaaaaa:f", 4))
  minute()
  await shown("1 due")
})

it("keeps the newest reviews when an older read ends last", async () => {
  const { app, hidden, vault } = fakeApp({ "Bio.md": TWO })
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(app)
  plugin.status = plugin.addStatusBarItem() as never
  const { read } = vault.adapter
  let end = () => {}
  hidden.set(LOG, review("1", "g-aaaaaa:f"))
  vault.adapter.read = async (p) => {
    const text = await read(p)
    await new Promise<void>((resolve) => (end = resolve))
    return text
  }
  const older = plugin.refresh()
  await pause(5)
  vault.adapter.read = read
  hidden.set(LOG, hidden.get(LOG)! + review("2", "g-bbbbbb:f"))
  await plugin.refresh()
  end()
  await older
  expect(plugin.states.size).toBe(2)
})
