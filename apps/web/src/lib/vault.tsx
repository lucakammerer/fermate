import type { Course, FileInfo, Stats } from "@fermate/core"
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react"
import { api } from "./api"
import { useI18n } from "./i18n"
import { useVaultEvents } from "./events"
import { parse, tabs, useTabs, withSide } from "./tabs"
import { keep } from "./keep"

export { decodePath } from "./tabs"

interface VaultState {
  files: FileInfo[]
  aliases: Record<string, string>
  courses: Course[]
  due: number
  stats: Stats | null
  /** The server did not answer the last time. */
  offline: boolean
  refresh: () => void
  pins: string[]
  togglePin: (path: string) => void
  /** Files that were pinned have other paths now, or none. */
  movePins: (to: (path: string) => string | null) => void
  /** The note next to the page, which stands in the address of the tab. */
  side: string | null
  setSide: (path: string | null) => void
}

const Ctx = createContext<VaultState>({ files: [], aliases: {}, courses: [], due: 0, stats: null, offline: false, refresh: () => {}, pins: [], togglePin: () => {}, movePins: () => {}, side: null, setSide: () => {} })

export function VaultProvider({ children }: { children: ReactNode }) {
  const [files, setFiles] = useState<FileInfo[]>([])
  const [aliases, setAliases] = useState<Record<string, string>>({})
  const [courses, setCourses] = useState<Course[]>([])
  const [stats, setStats] = useState<Stats | null>(null)
  const [offline, setOffline] = useState(false)
  const [pins, setPins] = useState<string[]>(() => JSON.parse(localStorage.getItem("fermate.pins") ?? "[]"))
  useTabs()
  const side = parse(tabs.href).params.get("side")
  useEffect(() => keep("fermate.pins", JSON.stringify(pins)), [pins])
  const togglePin = useCallback((path: string) => setPins((p) => (p.includes(path) ? p.filter((x) => x !== path) : [...p, path])), [])
  const movePins = useCallback((to: (path: string) => string | null) => setPins((p) => p.map(to).filter((x) => x !== null)), [])
  const setSide = useCallback((path: string | null) => tabs.go(withSide(tabs.href, path)), [])
  const refresh = useCallback(() => {
    api.files().then((f) => (setFiles(f), setOffline(false)), () => setOffline(true))
    api.aliases().then(setAliases, () => {})
    api.courses().then(setCourses, () => {})
    api.stats().then(setStats, () => {})
  }, [])
  useEffect(refresh, [refresh])
  useVaultEvents(refresh)
  const due = stats ? (stats.queue ?? stats.due) : 0
  return <Ctx.Provider value={{ files, aliases, courses, due, stats, offline, refresh, pins, togglePin, movePins, side, setSide }}>{children}</Ctx.Provider>
}

export const useVault = () => useContext(Ctx)

export const notePath = (path: string) => `/note/${path.split("/").map(encodeURIComponent).join("/")}`
export const pdfPath = (path: string) => `/pdf/${path.split("/").map(encodeURIComponent).join("/")}`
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
