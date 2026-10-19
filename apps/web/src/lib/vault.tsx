import type { Course, FileInfo } from "@gyrus/core"
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react"
import { api } from "./api"
import { useVaultEvents } from "./events"

interface VaultState {
  files: FileInfo[]
  courses: Course[]
  due: number
  refresh: () => void
}

const Ctx = createContext<VaultState>({ files: [], courses: [], due: 0, refresh: () => {} })

export function VaultProvider({ children }: { children: ReactNode }) {
  const [files, setFiles] = useState<FileInfo[]>([])
  const [courses, setCourses] = useState<Course[]>([])
  const [due, setDue] = useState(0)
  const refresh = useCallback(() => {
    api.files().then(setFiles, () => {})
    api.courses().then(setCourses, () => {})
    api.stats().then((s) => setDue(s.queue ?? s.due), () => {})
  }, [])
  useEffect(refresh, [refresh])
  useVaultEvents((e) => {
    if (e.type === "reviews" || e.type === "file") refresh()
  })
  return <Ctx.Provider value={{ files, courses, due, refresh }}>{children}</Ctx.Provider>
}

export const useVault = () => useContext(Ctx)

export const notePath = (path: string) => `/note/${path.split("/").map(encodeURIComponent).join("/")}`
export const pdfPath = (path: string) => `/pdf/${path.split("/").map(encodeURIComponent).join("/")}`
export const fileHref = (f: Pick<FileInfo, "path" | "kind">) => (f.kind === "pdf" ? pdfPath(f.path) : notePath(f.path))
export const decodePath = (p: string) => p.split("/").map(decodeURIComponent).join("/")
