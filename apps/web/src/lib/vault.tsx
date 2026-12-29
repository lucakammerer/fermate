import type { Course, FileInfo, Stats } from "@fermate/core"
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react"
import { api, known } from "./api"
import { base } from "./base"
import { useVaultEvents } from "./events"
import { useI18n } from "./i18n"
import { nav, parse, useNav, withSide } from "./nav"
import { keep } from "./keep"

const PINS = `fermate.pins${base}`

interface VaultState {
  files: FileInfo[]
  aliases: Record<string, string>
  courses: Course[]
  tags: { tag: string; count: number }[]
  due: number
  stats: Stats | null
  /** The server did not answer the last time. */
  offline: boolean
  refresh: () => void
  pins: string[]
  togglePin: (path: string) => void
  /** Files that were pinned have other paths now, or none. */
  movePins: (to: (path: string) => string | null) => void
  /** The note next to the page, which stands in the address. */
  side: string | null
  setSide: (path: string | null) => void
}

const Ctx = createContext<VaultState>({ files: [], aliases: {}, courses: [], tags: [], due: 0, stats: null, offline: false, refresh: () => {}, pins: [], togglePin: () => {}, movePins: () => {}, side: null, setSide: () => {} })

export function VaultProvider({ children }: { children: ReactNode }) {
  const [files, setFiles] = useState(() => known<FileInfo[]>("/api/files") ?? [])
  const [aliases, setAliases] = useState(() => known<Record<string, string>>("/api/aliases") ?? {})
  const [courses, setCourses] = useState(() => known<Course[]>("/api/courses") ?? [])
  const [tags, setTags] = useState(() => known<VaultState["tags"]>("/api/tags") ?? [])
  const [stats, setStats] = useState(() => known<Stats>("/api/stats") ?? null)
  const [offline, setOffline] = useState(false)
  const [pins, setPins] = useState<string[]>(() => JSON.parse(localStorage.getItem(PINS) ?? "[]"))
  const side = parse(useNav().href).params.get("side")
  useEffect(() => keep(PINS, JSON.stringify(pins)), [pins])
  const togglePin = useCallback((path: string) => setPins((p) => (p.includes(path) ? p.filter((x) => x !== path) : [...p, path])), [])
  const movePins = useCallback((to: (path: string) => string | null) => setPins((p) => p.map(to).filter((x) => x !== null)), [])
  const setSide = useCallback((path: string | null) => nav.go(withSide(nav.state.href, path)), [])
  const refresh = useCallback(() => {
    api.files().then((f) => (setFiles(f), setOffline(false)), () => setOffline(true))
    api.aliases().then(setAliases, () => {})
    api.courses().then(setCourses, () => {})
    api.tags().then(setTags, () => {})
    api.stats().then(setStats, () => {})
  }, [])
  useEffect(refresh, [refresh])
  useVaultEvents(refresh)
  const due = stats ? (stats.queue ?? stats.due) : 0
  return <Ctx.Provider value={{ files, aliases, courses, tags, due, stats, offline, refresh, pins, togglePin, movePins, side, setSide }}>{children}</Ctx.Provider>
}

export const useVault = () => useContext(Ctx)

export const notePath = (path: string) => `/note/${path.split("/").map(encodeURIComponent).join("/")}`
export const pdfPath = (path: string) => `/pdf/${path.split("/").map(encodeURIComponent).join("/")}`
/** The page of a course: its numbers, notes and settings. With `exam` it opens at those. */
export const coursePath = (id: string, exam = false) => `/courses?course=${encodeURIComponent(id)}${exam ? "&exam" : ""}`
export const fileHref = (f: Pick<FileInfo, "path" | "kind">) => (f.kind === "pdf" ? pdfPath(f.path) : notePath(f.path))

/** Where a file belongs, in a few words. */
export function usePlaceOf(): (path: string) => string {
  const { t } = useI18n()
  const { courses } = useVault()
  return (path) => (courses.some((c) => c.path === path) ? t("course") : courses.find((c) => c.id === folderOf(path))?.title || folderOf(path) || t("notes"))
}

const collator = new Intl.Collator(undefined, { numeric: true })
/** By file name, so that "01 Limits" and "Lecture 10" come where their author wants them. */
export const byPath = (a: { path: string }, b: { path: string }) => collator.compare(a.path, b.path)
export const folderOf = (path: string) => path.split("/").slice(0, -1).join("/")
export const nameOf = (path: string) => path.split("/").pop()!.replace(/\.md$/i, "")
/** What a file is called on the screen. */
export const titleOf = (files: FileInfo[], path: string) => files.find((f) => f.path === path)?.title ?? nameOf(path)
