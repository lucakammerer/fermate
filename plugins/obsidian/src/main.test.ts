import { expect, it, vi } from "vitest"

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
  return { TFile, Plugin, Modal: class {}, Component: class {}, MarkdownRenderer: {}, Notice: class {}, debounce: (f: () => void) => f }
})

const { TFile } = await import("obsidian")
const { default: GyrusPlugin } = await import("./main")

function fakeApp(files: Record<string, string>) {
  const hidden = new Map<string, string>()
  const vault = {
    getMarkdownFiles: () => Object.keys(files).map((p) => new (TFile as unknown as new (p: string) => object)(p)),
    getAbstractFileByPath: (p: string) => (p in files ? new (TFile as unknown as new (p: string) => object)(p) : null),
    cachedRead: async (f: { path: string }) => files[f.path],
    process: async (f: { path: string }, fn: (s: string) => string) => (files[f.path] = fn(files[f.path])),
    on: () => ({}),
    adapter: {
      exists: async (p: string) => hidden.has(p) || p === ".gyrus",
      read: async (p: string) => hidden.get(p)!,
      write: async (p: string, d: string) => void hidden.set(p, d),
      append: async (p: string, d: string) => void hidden.set(p, (hidden.get(p) ?? "") + d),
      mkdir: async () => {},
    },
  }
  return { app: { vault, workspace: { onLayoutReady: () => {} } }, files, hidden }
}

it("counts due cards, writes ids on first review and logs undo", async () => {
  const { app, files, hidden } = fakeApp({
    "Bio/course.md": "---\ntitle: Biology\nexam: 2030-01-01\n---\n# Biology\n",
    "Bio/Cells.md": "# Cells\n\n- Mitochondria >> powerhouse\n- Nucleus :: holds the DNA\n",
  })
  const plugin = new (GyrusPlugin as unknown as new (app: unknown) => InstanceType<typeof GyrusPlugin>)(app)
  plugin.status = plugin.addStatusBarItem() as never
  await plugin.refresh()
  expect(plugin.courses.map((c) => c.title)).toEqual(["Biology"])
  expect(plugin.queue()).toHaveLength(3)

  await plugin.grade(plugin.queue()[0], 4, 1200)
  const id = /\^(g-[a-z0-9]{6})/.exec(files["Bio/Cells.md"])![1]
  expect(files["Bio/Cells.md"]).toBe(`# Cells\n\n- Mitochondria >> powerhouse ^${id}\n- Nucleus :: holds the DNA\n`)
  expect(JSON.parse(hidden.get(".gyrus/reviews.jsonl")!.trim()).key).toBe(`${id}:f`)
  expect(plugin.queue()).toHaveLength(2)

  expect(await plugin.undo()).toBe(`${id}:f`)
  expect(plugin.states.get(`${id}:f`)).toBeUndefined()
  expect(plugin.queue()).toHaveLength(3)
})
