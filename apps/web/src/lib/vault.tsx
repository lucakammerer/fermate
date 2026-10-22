import type { Course, FileInfo } from "@gyrus/core"
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react"
import { api } from "./api"
import { useVaultEvents } from "./events"

interface VaultState {
  files: FileInfo[]
  aliases: Record<string, string>
  courses: Course[]
  due: number
  refresh: () => void
  pins: string[]
  togglePin: (path: string) => void
  side: string | null
  setSide: (path: string | null) => void
}

const Ctx = createContext<VaultState>({ files: [], aliases: {}, courses: [], due: 0, refresh: () => {}, pins: [], togglePin: () => {}, side: null, setSide: () => {} })

export function VaultProvider({ children }: { children: ReactNode }) {
  const [files, setFiles] = useState<FileInfo[]>([])
  const [aliases, setAliases] = useState<Record<string, string>>({})
  const [courses, setCourses] = useState<Course[]>([])
  const [due, setDue] = useState(0)
  const [pins, setPins] = useState<string[]>(() => JSON.parse(localStorage.getItem("gyrus.pins") ?? "[]"))
  const [side, setSide] = useState<string | null>(null)
  const togglePin = useCallback((path: string) => {
    setPins((p) => {
      const next = p.includes(path) ? p.filter((x) => x !== path) : [...p, path]
      localStorage.setItem("gyrus.pins", JSON.stringify(next))
      return next
    })
  }, [])
  const refresh = useCallback(() => {
    api.files().then(setFiles, () => {})
    api.aliases().then(setAliases, () => {})
    api.courses().then(setCourses, () => {})
    api.stats().then((s) => setDue(s.queue ?? s.due), () => {})
  }, [])
  useEffect(refresh, [refresh])
  useVaultEvents((e) => {
    if (e.type === "reviews" || e.type === "file") refresh()
  })
  return <Ctx.Provider value={{ files, aliases, courses, due, refresh, pins, togglePin, side, setSide }}>{children}</Ctx.Provider>
}

export const useVault = () => useContext(Ctx)

export const notePath = (path: string) => `/note/${path.split("/").map(encodeURIComponent).join("/")}`
export const pdfPath = (path: string) => `/pdf/${path.split("/").map(encodeURIComponent).join("/")}`
export const fileHref = (f: Pick<FileInfo, "path" | "kind">) => (f.kind === "pdf" ? pdfPath(f.path) : notePath(f.path))
export const decodePath = (p: string) => p.split("/").map(decodeURIComponent).join("/")
