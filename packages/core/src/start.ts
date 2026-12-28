/** The address of an API call. The server and the app have to write it in the same way. */
export function apiUrl(path: string, params: Record<string, string | number | undefined> = {}): string {
  const query = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") query.set(k, String(v))
  const s = query.toString()
  return s ? `${path}?${s}` : path
}

/** How many hits the search page asks for. */
export const SEARCH_MAX = 100

/** What the frame around every page needs. */
export const FRAME_URLS = ["/api/files", "/api/aliases", "/api/courses", "/api/stats", "/api/tags"].map((path) => apiUrl(path))

const decode = (path: string) => {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

/** The API calls whose answers a page needs for its first picture, without those of the frame. `path` is that of the page below the base of the app, `search` begins with "?" or is empty. */
export function pageUrls(path: string, search = ""): string[] {
  const params = new URLSearchParams(search)
  const [, view, rest = ""] = /^\/([^/]*)\/?(.*)$/.exec(path) ?? []
  const file = decode(rest)
  const side = params.get("side")
  const beside = side && !/\.pdf$/i.test(side) ? [apiUrl("/api/file", { path: side }), apiUrl("/api/cards", { path: side })] : []
  switch (view) {
    case "review":
      return [apiUrl("/api/due", { course: params.get("course") ?? undefined, path: params.get("path") ?? undefined }), ...beside]
    case "plan":
      return [apiUrl("/api/plan"), ...beside]
    case "search":
      return (params.get("q")?.trim().length ?? 0) > 1 ? [apiUrl("/api/search", { q: params.get("q")!.trim(), limit: SEARCH_MAX })] : []
    case "tag":
      return [apiUrl("/api/tag", { tag: file })]
    case "pdf":
      return [apiUrl("/api/backlinks", { path: file }), ...beside]
    case "note":
      return [...["/api/file", "/api/cards", "/api/due", "/api/backlinks", "/api/unlinked"].map((url) => apiUrl(url, { path: file })), ...beside]
    default:
      return []
  }
}

/** All that the server puts into the block #start of a page. */
export const startUrls = (path: string, search = ""): string[] => [...FRAME_URLS, ...pageUrls(path, search)]
