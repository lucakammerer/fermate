import type { Backlink, Course, DueCard, FileInfo, PlanCourse, PlanDay, SearchHit, Stats } from "@fermate/core"
import { base } from "./base"

export interface Mention {
  path: string
  title: string
  line: number
  text: string
}

export interface GeneratedCard {
  type: "basic" | "reverse" | "concept" | "cloze" | "multiline"
  front: string
  back: string
}

/** The save `n` of an open note. The server makes each one only once. */
export interface SaveId {
  page: string
  n: number
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(String(body.error ?? status))
  }
}

async function req<T>(method: string, url: string, body?: unknown, init?: RequestInit): Promise<T> {
  const res = await fetch(base + url, {
    ...init,
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, data)
  return data as T
}

/** For requests that `Drafts` sends one after the other, so that one without an answer does not hold up the rest for ever. */
const timed = (ms = 20_000): RequestInit => ({ signal: AbortSignal.timeout(ms) })
/** Browsers send at most 64 KiB for a page that is closed. */
const outlivesPage = (content: string) => new Blob([JSON.stringify(content)]).size < 60_000

const qs = (o: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "") p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ""
}

export const api = {
  files: () => req<FileInfo[]>("GET", "/api/files"),
  file: (path: string) => req<{ content: string; hash: string }>("GET", `/api/file${qs({ path })}`, undefined, timed()),
  save: (path: string, content: string, baseHash: string | null, save: SaveId) => req<{ hash: string }>("PUT", "/api/file", { path, content, baseHash, save }, { ...timed(), keepalive: outlivesPage(content) }),
  create: (path: string, content = "") => req<{ path: string; hash: string }>("POST", "/api/file", { path, content }),
  search: (q: string, limit = 20) => req<SearchHit[]>("GET", `/api/search${qs({ q, limit })}`),
  backlinks: (path: string) => req<Backlink[]>("GET", `/api/backlinks${qs({ path })}`),
  resolve: (target: string, from: string, isMarkdown: boolean) => req<{ path: string | null; anchor: string }>("GET", `/api/resolve${qs({ target, from, markdown: String(isMarkdown) })}`),
  cards: (path: string) => req<DueCard[]>("GET", `/api/cards${qs({ path })}`),
  due: (course?: string, path?: string) => req<DueCard[]>("GET", `/api/due${qs({ course, path })}`),
  rename: (from: string, to: string) => req<{ path: string; updated: string[] }>("POST", "/api/rename", { from, to }, timed()),
  trash: (path: string) => req<{ path: string }>("DELETE", `/api/file${qs({ path })}`, undefined, timed()),
  blockref: (path: string, line: number) => req<{ id: string }>("POST", "/api/blockref", { path, line }),
  preview: (target: string, from?: string) => req<{ path: string; title: string; markdown: string }>("GET", `/api/preview${qs({ target, from })}`),
  tag: (tag: string) => req<{ notes: { path: string; title: string }[]; lines: Mention[] }>("GET", `/api/tag${qs({ tag })}`),
  unlinked: (path: string) => req<Mention[]>("GET", `/api/unlinked${qs({ path })}`),
  linkMention: (path: string, line: number, target: string) => req<{ ok: true }>("POST", "/api/link-mention", { path, line, target }),
  daily: (date?: string) => req<{ path: string }>("POST", "/api/daily", { date }),
  templates: () => req<{ path: string; title: string }[]>("GET", "/api/templates"),
  upload: async (file: File) => {
    const res = await fetch(`${base}/api/upload${qs({ name: file.name })}`, { method: "POST", body: file })
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})))
    return (await res.json()) as { path: string }
  },
  append: (path: string, markdown: string) => req<{ hash: string }>("POST", "/api/append", { path, markdown }),
  aliases: () => req<Record<string, string>>("GET", "/api/aliases"),
  /** Can change links in many notes. */
  renameFolder: (from: string, to: string) => req<{ moved: string[] }>("POST", "/api/rename-folder", { from, to }, timed(120_000)),
  tags: () => req<{ tag: string; count: number }[]>("GET", "/api/tags"),
  grade: (body: { key: string; rating: number; ms: number; id: string; reps: number }) => req<DueCard>("POST", "/api/grade", body),
  undo: (id: string) => req<{ card: DueCard | null }>("POST", "/api/undo", { id }),
  stats: (course?: string) => req<Stats>("GET", `/api/stats${qs({ course })}`),
  courses: () => req<Course[]>("GET", "/api/courses"),
  updateCourse: (path: string, patch: { exam?: string | null; exam_mode?: boolean; retention?: number }) => req<{ hash: string }>("PATCH", "/api/courses", { path, ...patch }),
  plan: () => req<{ courses: PlanCourse[]; days: PlanDay[] }>("GET", "/api/plan"),
  highlight: (body: { pdf: string; page: number; text: string; note?: string; card?: { front: string; back: string } }) =>
    req<{ path: string; blockId: string }>("POST", "/api/highlight", body),
  aiAvailable: () => req<{ available: boolean }>("GET", "/api/ai"),
  generate: (path: string) => req<GeneratedCard[]>("POST", "/api/ai/cards", { path }),
  addCards: (path: string, cards: GeneratedCard[]) => req<{ ok: true }>("POST", "/api/cards", { path, cards }),
  raw: (path: string) => `${base}/api/raw${qs({ path })}`,
}
