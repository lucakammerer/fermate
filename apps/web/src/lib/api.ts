import { type Backlink, type Course, type DueCard, type FileInfo, type PlanCourse, type PlanDay, type SearchHit, type Stats, apiUrl, pageUrls } from "@fermate/core"
import { base } from "./base"
import { demoIsOver } from "./demo"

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

/** Answers that are there before they are asked for: those that came with the page, and those of pages that somebody is about to open. */
const ahead = new Map<string, { value?: unknown; answer: Promise<unknown>; until: number }>()
/** Every event of the vault makes them old before that. */
const AHEAD_MS = 60_000

for (const [url, value] of Object.entries(JSON.parse(globalThis.document?.getElementById("start")?.textContent ?? "{}") as Record<string, unknown>)) ahead.set(url, { value, answer: Promise.resolve(value), until: Infinity })
/** Whether the page came with its data. They can be older than the page, if the browser kept it. */
export const cameWithData = ahead.size > 0

/** An answer that is there already, for the first picture of a view. It stays there for the call that follows. */
export const known = <T>(url: string): T | undefined => ahead.get(url)?.value as T | undefined

/** Asks for all that a page needs, when a pointer or the focus is on its link. */
export function askAhead(href: string): void {
  const [path, search] = href.slice(base.length).split("?")
  for (const url of pageUrls(path, search)) {
    if ((ahead.get(url)?.until ?? 0) > Date.now()) continue
    const entry = { value: undefined as unknown, answer: ask(url, timed()), until: Date.now() + AHEAD_MS }
    ahead.set(url, entry)
    entry.answer.then((value) => void (entry.value = value), () => ahead.get(url) === entry && ahead.delete(url))
  }
}

/** Something has changed, so what was asked for ahead is old. */
export const forgetAhead = (): void => ahead.clear()

async function ask(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(base + url, init)
  if (res.ok) return res.json()
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (data.error === "demo_over" || data.error === "demo_full") demoIsOver(data.error)
  throw new ApiError(res.status, data)
}

function req<T>(method: string, url: string, body?: unknown, init?: RequestInit): Promise<T> {
  if (method !== "GET") forgetAhead()
  const entry = ahead.get(url)
  if (entry) {
    ahead.delete(url)
    if (entry.until > Date.now()) return entry.answer as Promise<T>
  }
  const answer = ask(url, {
    ...init,
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as Promise<T>
  // What was asked for meanwhile can be from before it.
  return method === "GET" ? answer : answer.finally(forgetAhead)
}

/** For requests that others wait for, so that one without an answer does not hold up the rest for ever. */
const timed = (ms = 20_000): RequestInit => ({ signal: AbortSignal.timeout(ms) })
/** Browsers send at most 64 KiB for a page that is closed. */
const outlivesPage = (content: string) => new Blob([JSON.stringify(content)]).size < 60_000

export const api = {
  files: () => req<FileInfo[]>("GET", "/api/files"),
  file: (path: string) => req<{ content: string; hash: string }>("GET", apiUrl("/api/file", { path }), undefined, timed()),
  save: (path: string, content: string, baseHash: string | null, save: SaveId) => req<{ hash: string }>("PUT", "/api/file", { path, content, baseHash, save }, { ...timed(), keepalive: outlivesPage(content) }),
  create: (path: string, content = "") => req<{ path: string; hash: string }>("POST", "/api/file", { path, content }),
  search: (q: string, limit = 20) => req<SearchHit[]>("GET", apiUrl("/api/search", { q, limit })),
  backlinks: (path: string) => req<Backlink[]>("GET", apiUrl("/api/backlinks", { path })),
  resolve: (target: string, from: string, isMarkdown: boolean) => req<{ path: string | null; anchor: string }>("GET", apiUrl("/api/resolve", { target, from, markdown: String(isMarkdown) })),
  cards: (path: string) => req<DueCard[]>("GET", apiUrl("/api/cards", { path })),
  due: (course?: string, path?: string) => req<DueCard[]>("GET", apiUrl("/api/due", { course, path })),
  rename: (from: string, to: string) => req<{ path: string; updated: string[] }>("POST", "/api/rename", { from, to }, timed()),
  trash: (path: string) => req<{ path: string }>("DELETE", apiUrl("/api/file", { path }), undefined, timed()),
  blockref: (path: string, line: number) => req<{ id: string }>("POST", "/api/blockref", { path, line }),
  preview: (target: string, from?: string) => req<{ path: string; title: string; markdown: string }>("GET", apiUrl("/api/preview", { target, from })),
  tag: (tag: string) => req<{ notes: { path: string; title: string }[]; lines: Mention[] }>("GET", apiUrl("/api/tag", { tag })),
  unlinked: (path: string) => req<Mention[]>("GET", apiUrl("/api/unlinked", { path })),
  linkMention: (path: string, line: number, target: string) => req<{ ok: true }>("POST", "/api/link-mention", { path, line, target }),
  daily: (date?: string) => req<{ path: string }>("POST", "/api/daily", { date }),
  templates: () => req<{ path: string; title: string }[]>("GET", "/api/templates"),
  upload: async (file: File) => {
    const res = await fetch(`${base}${apiUrl("/api/upload", { name: file.name })}`, { method: "POST", body: file })
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})))
    return (await res.json()) as { path: string }
  },
  append: (path: string, markdown: string) => req<{ hash: string }>("POST", "/api/append", { path, markdown }),
  aliases: () => req<Record<string, string>>("GET", "/api/aliases"),
  /** Can change links in many notes. */
  renameFolder: (from: string, to: string) => req<{ moved: string[] }>("POST", "/api/rename-folder", { from, to }, timed(120_000)),
  tags: () => req<{ tag: string; count: number }[]>("GET", "/api/tags"),
  /** `ago`: how long ago the answer was given, as the clocks can differ. */
  grade: (body: { key: string; rating: number; ms: number; id: string; reps: number; ago: number }) => req<DueCard>("POST", "/api/grade", body, { ...timed(), keepalive: true }),
  undo: (id: string) => req<{ card: DueCard | null }>("POST", "/api/undo", { id }, { ...timed(), keepalive: true }),
  stats: (course?: string) => req<Stats>("GET", apiUrl("/api/stats", { course })),
  courses: () => req<Course[]>("GET", "/api/courses"),
  updateCourse: (path: string, patch: { exam?: string | null; exam_mode?: boolean; retention?: number }) => req<{ hash: string }>("PATCH", "/api/courses", { path, ...patch }),
  plan: () => req<{ courses: PlanCourse[]; days: PlanDay[] }>("GET", "/api/plan"),
  highlight: (body: { pdf: string; page: number; text: string; note?: string; card?: { front: string; back: string } }) =>
    req<{ path: string; blockId: string }>("POST", "/api/highlight", body),
  aiAvailable: () => req<{ available: boolean }>("GET", "/api/ai"),
  generate: (path: string) => req<GeneratedCard[]>("POST", "/api/ai/cards", { path }),
  addCards: (path: string, cards: GeneratedCard[]) => req<{ ok: true }>("POST", "/api/cards", { path, cards }),
  raw: (path: string) => `${base}${apiUrl("/api/raw", { path })}`,
}
