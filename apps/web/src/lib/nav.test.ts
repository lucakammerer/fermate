import { beforeEach, expect, it } from "vitest"
import { Nav } from "./nav"

const storage = () => {
  const kept = new Map<string, string>()
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
}

/** A window with a history like that of a browser. */
class Window {
  entries: { state: unknown; href: string }[]
  at = 0
  sessionStorage = storage()
  localStorage = storage()
  constructor(href: string) {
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
let nav: Nav
const back = (by = -1) => {
  w.at += by
  nav.moved()
}

beforeEach(() => {
  w = new Window("/")
  nav = new Nav(w)
})

it("knows what is behind and before a page, also after a reload", () => {
  nav.go("/plan")
  nav.go("/note/A.md")
  back()
  expect([nav.state.at, nav.state.last]).toEqual([1, 2])
  nav.places.set(1, 300)
  nav.keep()
  nav = new Nav(w)
  expect([nav.state.at, nav.state.last, nav.places.get(1)]).toEqual([1, 2, 300])
  nav.go("/courses")
  expect([nav.state.at, nav.state.last]).toEqual([2, 2])
})

it("starts a new page at the top where the history had another one before", () => {
  nav.go("/plan")
  nav.places.set(1, 300)
  back()
  nav.go("/courses")
  expect(nav.places.get(1)).toBeUndefined()
})

it("follows a renamed file, also in entries that lie behind", () => {
  nav.go("/note/Old/A%20b.md?side=Old%2FC.md")
  nav.go("/plan")
  nav.renamed((p) => p.replace("Old/", "New/"))
  back()
  expect(w.location.pathname + w.location.search).toBe("/note/New/A%20b.md?side=New%2FC.md")
  expect(nav.state.recent).toEqual(["New/A b.md"])
})

it("does not take a new file for the one that had its name before", () => {
  nav.go("/note/A.md")
  nav.renamed((p) => (p === "A.md" ? "B.md" : p))
  nav.go("/note/A.md")
  nav.go("/plan")
  back()
  expect(nav.state.href).toBe("/note/A.md")
  back()
  expect(nav.state.href).toBe("/note/B.md")
})

it("follows a course whose folder has another name", () => {
  nav.go("/courses?course=Bio%20eins&exam")
  nav.renamed((p) => (p.startsWith("Bio eins/") ? `Bio & zwei/${p.slice(9)}` : p))
  expect(nav.state.href).toBe("/courses?course=Bio%20%26%20zwei&exam")
})

it("leaves the page of a file that is gone, and closes it at the side", () => {
  nav.go("/note/A.md?side=B.md")
  nav.renamed((p) => (p === "B.md" ? null : p))
  expect(nav.state.href).toBe("/note/A.md")
  nav.renamed((p) => (p === "A.md" ? null : p), "/note/Course/course.md")
  expect([nav.state.href, nav.state.at]).toEqual(["/note/Course/course.md", 1])
})
