import { beforeEach, expect, it } from "vitest"
import { Tabs } from "./tabs"

const storage = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}

/** A window with a history like that of a browser. */
class Window {
  entries: { state: unknown; href: string }[]
  at = 0
  sessionStorage = storage()
  constructor(
    href: string,
    readonly localStorage = storage(),
  ) {
    this.entries = [{ state: null, href }]
  }
  get location() {
    const [pathname, search] = this.entries[this.at].href.split("?")
    return { pathname, search: search ? `?${search}` : "" }
  }
  get history() {
    return {
      state: this.entries[this.at].state,
      pushState: (state: unknown, _: string, href?: string | URL | null) => void this.entries.splice(++this.at, Infinity, { state, href: String(href) }),
      replaceState: (state: unknown, _: string, href?: string | URL | null) => void (this.entries[this.at] = { state, href: String(href) }),
    }
  }
}

let w: Window
let tabs: Tabs
const back = (by = -1) => {
  w.at += by
  tabs.back()
}
const shown = () => tabs.state.tabs.map((t) => (t.id === tabs.state.active ? `[${t.href}]` : t.href)).join(" ")

beforeEach(() => {
  w = new Window("/")
  tabs = new Tabs(w)
})

it("shows from the sidebar what is open already in its tab", () => {
  tabs.go("/plan")
  tabs.open("/note/A.md?side=B.md")
  tabs.show("/plan")
  expect(shown()).toBe("[/plan] /note/A.md?side=B.md")
  tabs.show("/note/A.md")
  expect(shown()).toBe("/plan [/note/A.md?side=B.md]")
  tabs.show("/note/C.md")
  expect(shown()).toBe("/plan [/note/C.md]")
  back()
  back()
  expect(shown()).toBe("[/plan] /note/A.md?side=B.md")
})

it("goes back through links and tabs, also to a tab that was closed", () => {
  tabs.go("/note/A.md")
  tabs.open("/note/B.md")
  tabs.go("/note/C.md")
  expect(shown()).toBe("/note/A.md [/note/C.md]")
  back()
  expect(shown()).toBe("/note/A.md [/note/B.md]")
  back()
  expect(shown()).toBe("[/note/A.md] /note/B.md")
  back(1)
  expect(shown()).toBe("/note/A.md [/note/B.md]")
  tabs.close(tabs.state.active)
  expect([shown(), w.location.pathname]).toEqual(["[/note/A.md]", "/note/A.md"])
  tabs.go("/plan")
  back()
  back()
  back()
  expect([shown(), w.location.pathname]).toEqual(["[/]", "/"])
})

it("has the same tabs after a reload and in a new window", () => {
  tabs.open("/note/A.md", { background: true })
  tabs.open("/note/B.md")
  tabs.move(tabs.state.active, 0)
  tabs = new Tabs(w)
  expect(shown()).toBe("[/note/B.md] / /note/A.md")
  tabs = new Tabs(new Window("/note/A.md", w.localStorage))
  expect(shown()).toBe("/note/B.md / [/note/A.md]")
  tabs = new Tabs(new Window("/plan", w.localStorage))
  expect(shown()).toBe("/note/B.md / /note/A.md [/plan]")
})

it("leaves the start page when the last tab is closed", () => {
  tabs.go("/plan")
  tabs.close(tabs.state.active)
  expect([shown(), w.location.pathname]).toEqual(["[/]", "/"])
})

it("follows files that are renamed and closes those that are deleted", () => {
  tabs.go("/note/Old%20folder/A%23.md?side=Old+folder%2FB.md")
  tabs.open("/note/Old%20folder/B.md?line=3")
  tabs.moved((p) => p.replace(/^Old folder\//, "New/"))
  expect(shown()).toBe("/note/New/A%23.md?side=New%2FB.md [/note/New/B.md?line=3]")
  expect(w.location.pathname).toBe("/note/New/B.md")
  tabs.moved((p) => (p === "New/B.md" ? null : p))
  expect([shown(), tabs.state.recent]).toEqual(["[/note/New/A%23.md]", ["New/A#.md"]])
})

it("goes on in a browser that has no room for the tabs", () => {
  w = new Window("/a")
  tabs = new Tabs(w)
  w.localStorage.setItem = () => {
    throw new DOMException("full", "QuotaExceededError")
  }
  tabs.open("/b")
  expect(shown()).toBe("/a [/b]")
})
