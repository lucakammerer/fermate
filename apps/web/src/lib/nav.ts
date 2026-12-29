import { useSyncExternalStore } from "react"
import type { BaseLocationHook, BaseSearchHook } from "wouter"
import { base } from "./base"

interface State {
  /** Path and search, with the base path of the app. */
  href: string
  /** Which entry of the history is shown, and which is the last one. */
  at: number
  last: number
  /** How the shown address was reached. Only a link starts at the top. "same" is a page whose address has changed. */
  came: "start" | "link" | "history" | "same"
  /** Paths of the last opened notes and PDFs, the newest first. */
  recent: readonly string[]
}

/** What `Nav` needs of a window. */
export interface Page {
  location: Pick<Location, "pathname" | "search">
  history: Pick<History, "state" | "pushState" | "replaceState">
  sessionStorage: Pick<Storage, "getItem" | "setItem">
  localStorage: Pick<Storage, "getItem" | "setItem">
}

const PLACES = "fermate.places"
const RECENT = `fermate.recent${base}`
const MAX_RECENT = 12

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

/** What makes an address another page. The rest of it only says where to begin. */
export function pageOf(href: string): string {
  const { path, params } = parse(href)
  return path === "/courses" ? `${path} ${params.get("course") ?? ""}` : path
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

/** The history of the browser. It only numbers the entries, to know their places and what "forward" leads to. */
export class Nav {
  state: State
  /** Where each entry was scrolled to. */
  readonly places: Map<number, number>
  /** Called while the page that is left is still there. */
  leaving: (next: string) => void = () => {}
  private readonly listeners = new Set<() => void>()
  /** An older entry can have a path that a file no longer has, or that another file has by now. */
  private moves: ((path: string) => string | null)[] = []
  /** How many of the moves each entry has followed. */
  private readonly followed = new Map<number, number>()

  constructor(private readonly page: Page) {
    const kept = JSON.parse(page.sessionStorage.getItem(PLACES) ?? "null") as { last: number; places: [number, number][] } | null
    const known = (page.history.state as { at?: number } | null)?.at
    const at = known ?? 0
    this.places = new Map(known === undefined ? [] : kept?.places)
    this.state = { href: this.here(), at, last: known === undefined ? 0 : Math.max(at, kept?.last ?? 0), came: "start", recent: JSON.parse(page.localStorage.getItem(RECENT) ?? "[]") as string[] }
    page.history.replaceState({ at }, "", this.state.href)
    this.set({})
  }

  readonly subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  get file(): string | undefined {
    return parse(this.state.href).file
  }

  /** The file at the side of the page that is shown. */
  get beside(): string | null {
    return parse(this.state.href).params.get("side")
  }

  readonly go = (href: string, { replace = false }: { replace?: boolean } = {}) => this.show(href, replace || href === this.state.href, replace ? "same" : "link")

  /** Another page takes the place of the one that is shown, as its file goes. */
  readonly instead = (href: string) => this.show(href, true, "link")

  /** The browser went back or forward, or the website shows another page in its window, which has no way to it. */
  readonly moved = ({ state }: { state?: unknown } = {}) => {
    const at = (this.page.history.state as { at?: number } | null)?.at ?? this.state.at
    const href = this.moves.slice(this.followed.get(at)).reduce((now, to) => this.follow(now, to) ?? now, this.here())
    this.leaving(href)
    const top = (state as { website?: number } | null)?.website
    if (top !== undefined) this.places.set(at, top)
    // Without need this would stop a second step back that is on its way.
    if (href !== this.here()) this.page.history.replaceState({ at }, "", href)
    this.set({ href, at, came: top === undefined ? "history" : "same" })
  }

  /** Files have other paths now. Without one the file is gone, and its page leads to `parent`. */
  renamed(to: (path: string) => string | null, parent = `${base}/`): void {
    this.moves.push(to)
    const href = this.follow(this.state.href, to)
    this.set({ recent: this.state.recent.map(to).filter((p) => p !== null) })
    if (href !== this.state.href) this.show(href ?? parent, true, href ? "same" : "link")
  }

  private show(href: string, stays: boolean, came: State["came"]): void {
    this.leaving(href)
    const at = this.state.at + (stays ? 0 : 1)
    this.page.history[stays ? "replaceState" : "pushState"]({ at }, "", href)
    if (came === "link") this.places.delete(at)
    this.set({ href, at, last: stays ? this.state.last : at, came })
  }

  /** For a reload. */
  readonly keep = () => {
    this.leaving(this.state.href)
    try {
      this.page.sessionStorage.setItem(PLACES, JSON.stringify({ last: this.state.last, places: [...this.places] }))
    } catch {
      // A browser without room only forgets the places.
    }
  }

  private follow(href: string, to: (path: string) => string | null): string | null {
    const { path, params, file } = parse(href)
    const now = file && to(file)
    if (now === null) return null
    const side = params.get("side")
    let next = side ? withSide(href, to(side)) : href
    const course = params.get("course")
    const moved = course && to(`${course}/`)?.slice(0, -1)
    if (moved && moved !== course) next = next.replace(/([?&]course=)[^&]*/, (_, key: string) => key + encodeURIComponent(moved))
    return now && now !== file ? next.replace(path, `/${path.split("/")[1]}/${encode(now)}`) : next
  }

  private here(): string {
    return this.page.location.pathname + this.page.location.search
  }

  private set(next: Partial<State>): void {
    const state = { ...this.state, ...next }
    const { file } = parse(state.href)
    if (file && state.recent[0] !== file) state.recent = [file, ...state.recent.filter((p) => p !== file)].slice(0, MAX_RECENT)
    this.state = state
    this.followed.set(state.at, this.moves.length)
    try {
      this.page.localStorage.setItem(RECENT, JSON.stringify(state.recent))
    } catch {
      // The same.
    }
    for (const l of this.listeners) l()
  }
}

export const nav: Nav = typeof window === "undefined" ? (undefined as never) : new Nav(window)
if (typeof window !== "undefined") {
  window.addEventListener("popstate", nav.moved)
  window.addEventListener("pagehide", nav.keep)
}

export const useNav = (): State => useSyncExternalStore(nav.subscribe, () => nav.state)

/** From inside a page a link to another file leaves the one at its side open, if there is room for both. */
const goInside = (href: string, options?: { replace?: boolean }) => {
  const side = nav.beside
  const { file, params } = parse(href)
  const both = side && file && file !== side && !params.has("side") && matchMedia("(min-width: 1101px)").matches
  nav.go(both ? withSide(href, side) : href, options)
}

const useQuery: BaseSearchHook = () => useNav().href.split("?")[1] ?? ""
const pathHook = (go: typeof nav.go): BaseLocationHook => () => [useNav().href.split("?")[0], go]

/** What a `Router` needs: around the whole app, and inside of a page. */
export const outside = { hook: pathHook((href, options) => nav.go(href, options)), searchHook: useQuery }
export const inside = { hook: pathHook(goInside), searchHook: useQuery }
