import type { Backlink, Course, DueCard, FileInfo, PlanCourse, PlanDay, SearchHit, Stats } from "@gyrus/core"

export interface GeneratedCard {
  type: "basic" | "reverse" | "concept" | "cloze" | "multiline"
  front: string
  back: string
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(String(body.error ?? status))
  }
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, data)
  return data as T
}

const qs = (o: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "") p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ""
}

export const api = {
  files: () => req<FileInfo[]>("GET", "/api/files"),
  file: (path: string) => req<{ content: string; hash: string }>("GET", `/api/file${qs({ path })}`),
  save: (path: string, content: string, baseHash: string | null) => req<{ hash: string }>("PUT", "/api/file", { path, content, baseHash }),
  create: (path: string, content = "") => req<{ path: string; hash: string }>("POST", "/api/file", { path, content }),
  search: (q: string, limit = 20) => req<SearchHit[]>("GET", `/api/search${qs({ q, limit })}`),
  backlinks: (path: string) => req<Backlink[]>("GET", `/api/backlinks${qs({ path })}`),
  resolve: (target: string, from?: string) => req<{ path: string | null }>("GET", `/api/resolve${qs({ target, from })}`),
  cards: (path: string) => req<DueCard[]>("GET", `/api/cards${qs({ path })}`),
  due: (course?: string) => req<DueCard[]>("GET", `/api/due${qs({ course })}`),
  grade: (key: string, rating: number, ms?: number) => req<DueCard>("POST", "/api/grade", { key, rating, ms }),
  undo: () => req<{ card: DueCard | null }>("POST", "/api/undo"),
  stats: (course?: string) => req<Stats>("GET", `/api/stats${qs({ course })}`),
  courses: () => req<Course[]>("GET", "/api/courses"),
  updateCourse: (path: string, patch: { exam?: string | null; exam_mode?: boolean; retention?: number }) => req<{ hash: string }>("PATCH", "/api/courses", { path, ...patch }),
  plan: () => req<{ courses: PlanCourse[]; days: PlanDay[] }>("GET", "/api/plan"),
  highlight: (body: { pdf: string; page: number; text: string; note?: string; card?: { front: string; back: string } }) =>
    req<{ path: string; blockId: string }>("POST", "/api/highlight", body),
  aiAvailable: () => req<{ available: boolean }>("GET", "/api/ai"),
  generate: (path: string) => req<GeneratedCard[]>("POST", "/api/ai/cards", { path }),
  addCards: (path: string, cards: GeneratedCard[]) => req<{ ok: true }>("POST", "/api/cards", { path, cards }),
  raw: (path: string) => `/api/raw${qs({ path })}`,
}
