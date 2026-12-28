import { expect, it, onTestFinished, vi } from "vitest"

const { El, dialog } = vi.hoisted(() => {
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
    button(label: string): El | undefined {
      if (this.tag === "button" && [this.text, this.children[0]?.text].includes(label)) return this
      return this.children.map((el) => el.button(label)).find(Boolean)
    }
  }
  return { El, dialog: { content: new El() } }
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
    scope = { register() {} }
    onOpen() {}
    open() {
      dialog.content = this.contentEl
      this.onOpen()
    }
  }
  class Component {
    load() {}
  }
  return { TFile, Plugin, Modal, Component, MarkdownRenderer: { render: async () => {} }, Notice: class {}, debounce: (f: () => void) => f }
})

const { TFile } = await import("obsidian")
const { default: FermatePlugin } = await import("./main")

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
    },
  }
  return { app: { vault, workspace: { onLayoutReady: () => {} } }, files, hidden }
}

/** Grades the first card in the dialog. In how many minutes was it to be due, and in how many is it? */
async function gradeInDialog(plugin: InstanceType<typeof FermatePlugin>, label: string, course?: string) {
  const button = (text: string) => vi.waitFor(() => dialog.content.button(text) ?? expect.fail(`No button ${text}`))
  const { key } = plugin.queue(course)[0]
  const reviews = plugin.states.get(key)?.history.length ?? 0
  plugin.openReview(course)
  ;(await button("Show answer (Space)")).onclick()
  const grade = await button(label)
  const shown = grade.children[1].text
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
  const { app } = fakeApp({ "Bio/course.md": "", "Bio/Cells.md": note, "Exam/course.md": "---\nexam: 2026-10-22\n---\n", "Exam/Cells.md": note })
  const plugin = new (FermatePlugin as unknown as new (app: unknown) => InstanceType<typeof FermatePlugin>)(app)
  plugin.status = plugin.addStatusBarItem() as never
  await plugin.refresh()
  const { shown, minutes } = await gradeInDialog(plugin, "4 Easy", "Exam")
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
