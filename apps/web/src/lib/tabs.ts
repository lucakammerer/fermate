import { useSyncExternalStore } from "react"
import type { BaseLocationHook, BaseSearchHook } from "wouter"
import { base } from "./base"

export interface Tab {
  id: string
  /** Path and search, with the base path of the app. */
  href: string
}

interface State {
  tabs: readonly Tab[]
  active: string
  /** Tabs that were shown since the page was loaded. Only these are in the page. */
  seen: readonly string[]
  /** Paths of the last opened notes and PDFs, the newest first. */
  recent: readonly string[]
  /** How the shown address was reached. Only a link starts at the top. */
  came: "link" | "back" | "tab"
}

/** What `Tabs` needs of a window. */
export interface Page {
  location: Pick<Location, "pathname" | "search">
  history: Pick<History, "state" | "pushState" | "replaceState">
  sessionStorage: Pick<Storage, "getItem" | "setItem">
  localStorage: Pick<Storage, "getItem" | "setItem">
}

const TABS = "fermate.tabs"
const RECENT = "fermate.recent"
const MAX_RECENT = 12
const newId = () => Math.random().toString(36).slice(2, 10)
const read = <T>(json: string | null): T | undefined => (json ? (JSON.parse(json) as T) : undefined)

const encode = (path: string) => path.split("/").map(encodeURIComponent).join("/")
const decode = (name: string) => {
  try {
    return decodeURIComponent(name)
  } catch {
    // The router has decoded it before, and there is a % in the name.
    return name
  }
}
export const decodePath = (p: string) => p.split("/").map(decode).join("/")

/** The address without the base path, and the file that it shows. */
export function parse(href: string): { path: string; params: URLSearchParams; file?: string } {
  const [path, search = ""] = href.slice(base.length).split("?")
  const file = /^\/(?:note|pdf)\/(.+)$/.exec(path)?.[1]
  return { path: path || "/", params: new URLSearchParams(search), file: file && decodePath(file) }
}

/** The address with another file at its side, or with none. */
export function withSide(href: string, side: string | null): string {
  const [path, search = ""] = href.split("?")
  const params = new URLSearchParams(search)
  if (side) params.set("side", side)
  else params.delete("side")
  const s = params.toString()
  return s ? `${path}?${s}` : path
}

/** The open tabs. The browser knows only one address, that of the active tab, and the tab of each entry of its history. */
export class Tabs {
  state: State
  private readonly listeners = new Set<() => void>()

  constructor(private readonly page: Page) {
    const here = this.here()
    const tabs = [...(read<Tab[]>(page.sessionStorage.getItem(TABS)) ?? read<Tab[]>(page.localStorage.getItem(TABS)) ?? [])]
    const known = (page.history.state as { tab?: string } | null)?.tab
    let at = tabs.findIndex((t) => t.id === known)
    if (at < 0) at = tabs.findIndex((t) => t.href === here)
    if (at < 0) at = tabs.push({ id: newId(), href: here }) - 1
    const { id } = (tabs[at] = { ...tabs[at], href: here })
    this.state = { tabs, active: id, seen: [id], recent: read<string[]>(page.localStorage.getItem(RECENT)) ?? [], came: "link" }
    page.history.replaceState({ tab: id }, "", here)
    this.set({})
  }

  readonly subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  get href(): string {
    return this.of(this.state.active)
  }

  /** The file at the side of the page that is shown. */
  get beside(): string | null {
    return parse(this.href).params.get("side")
  }

  of(id: string): string {
    return this.state.tabs.find((t) => t.id === id)?.href ?? this.here()
  }

  /** Shows another address in the active tab. */
  readonly go = (href: string, { replace = false }: { replace?: boolean } = {}) => {
    const { active } = this.state
    this.page.history[replace || href === this.href ? "replaceState" : "pushState"]({ tab: active }, "", href)
    this.set({ tabs: this.changed(active, href), came: "link" })
  }

  /** For the sidebar: what is open already is shown there, not a second time. */
  readonly show = (href: string) => {
    const bare = (x: string) => withSide(x, null)
    if (bare(href) === bare(this.href)) return this.go(href)
    const tab = this.state.tabs.find((t) => bare(t.href) === bare(href))
    if (tab) this.select(tab.id)
    else this.go(href)
  }

  open(href: string, { background = false } = {}): void {
    const tab = { id: newId(), href }
    const tabs = [...this.state.tabs]
    tabs.splice(this.index(this.state.active) + 1, 0, tab)
    this.set({ tabs })
    if (!background) this.select(tab.id)
  }

  select(id: string): void {
    if (id === this.state.active) return
    this.page.history.pushState({ tab: id }, "", this.of(id))
    this.set({ active: id, came: "tab" })
  }

  /** Without the last one there would be nothing to look at, so it leaves the start page. */
  close(id: string): void {
    const at = this.index(id)
    if (at < 0) return
    let tabs = this.state.tabs.filter((t) => t.id !== id)
    if (!tabs.length) tabs = [{ id: newId(), href: `${base}/` }]
    if (id !== this.state.active) return this.set({ tabs })
    const next = tabs[Math.min(at, tabs.length - 1)]
    this.page.history.replaceState({ tab: next.id }, "", next.href)
    this.set({ tabs, active: next.id, came: "tab" })
  }

  closeOthers(id: string): void {
    this.select(id)
    this.set({ tabs: this.state.tabs.filter((t) => t.id === id) })
  }

  /** `at` counts the other tabs. */
  move(id: string, at: number): void {
    const tab = this.state.tabs[this.index(id)]
    const tabs = this.state.tabs.filter((t) => t !== tab)
    tabs.splice(Math.max(0, at), 0, tab)
    this.set({ tabs })
  }

  /** The browser went back or forward, maybe to a tab that is closed by now. */
  back(): void {
    const known = (this.page.history.state as { tab?: string } | null)?.tab
    const id = known && this.index(known) >= 0 ? known : this.state.active
    if (id !== known) this.page.history.replaceState({ tab: id }, "", this.here())
    this.set({ tabs: this.changed(id, this.here()), active: id, came: "back" })
  }

  /** Files have other paths now. Without one the file is gone, and so are its tabs. */
  moved(to: (path: string) => string | null): void {
    const follow = (href: string) => {
      const { path, params, file } = parse(href)
      const now = file && to(file)
      if (now === null) return null
      const side = params.get("side")
      const next = side ? withSide(href, to(side)) : href
      return now && now !== file ? next.replace(path, `/${path.split("/")[1]}/${encode(now)}`) : next
    }
    const recent = this.state.recent.map(to).filter((p) => p !== null)
    const tabs = this.state.tabs.map((t) => ({ ...t, href: follow(t.href) }))
    this.set({ recent, tabs: tabs.map((t) => ({ ...t, href: t.href ?? `${base}/` })) })
    for (const t of tabs) if (t.href === null) this.close(t.id)
    if (this.href !== this.here()) this.page.history.replaceState({ tab: this.state.active }, "", this.href)
  }

  private here(): string {
    return this.page.location.pathname + this.page.location.search
  }

  private index(id: string): number {
    return this.state.tabs.findIndex((t) => t.id === id)
  }

  private changed(id: string, href: string): Tab[] {
    return this.state.tabs.map((t) => (t.id === id ? { id, href } : t))
  }

  private set(next: Partial<State>): void {
    const s = { ...this.state, ...next }
    const open = new Set(s.tabs.map((t) => t.id))
    s.seen = [...new Set([...s.seen, s.active])].filter((id) => open.has(id))
    const file = parse(s.tabs.find((t) => t.id === s.active)!.href).file
    if (file) s.recent = [file, ...s.recent.filter((p) => p !== file)].slice(0, MAX_RECENT)
    this.state = s
    const json = JSON.stringify(s.tabs)
    try {
      this.page.sessionStorage.setItem(TABS, json)
      this.page.localStorage.setItem(TABS, json)
      this.page.localStorage.setItem(RECENT, JSON.stringify(s.recent))
    } catch {
      // A browser without room only forgets the tabs.
    }
    for (const l of this.listeners) l()
  }
}

export const tabs: Tabs = typeof window === "undefined" ? (undefined as never) : new Tabs(window)
if (typeof window !== "undefined") window.addEventListener("popstate", () => tabs.back())

export const useTabs = (): State => useSyncExternalStore(tabs.subscribe, () => tabs.state)

/** From inside a page a link to another file leaves the one at its side open, if there is room for both. */
const goInside = (href: string, options?: { replace?: boolean }) => {
  const side = parse(tabs.href).params.get("side")
  const { file, params } = parse(href)
  const both = side && file && file !== side && !params.has("side") && matchMedia("(min-width: 1100px)").matches
  tabs.go(both ? withSide(href, side) : href, options)
}

/** The hooks of a `Router` for one tab, or for the sidebar around them. */
export function routerOf(id?: string): { hook: BaseLocationHook; searchHook: BaseSearchHook } {
  const go = id ? goInside : tabs.show
  const useHref = () => useSyncExternalStore(tabs.subscribe, () => (id ? tabs.of(id) : tabs.href))
  const usePath: BaseLocationHook = () => [useHref().split("?")[0], go]
  const useQuery: BaseSearchHook = () => useHref().split("?")[1] ?? ""
  return { hook: usePath, searchHook: useQuery }
}
