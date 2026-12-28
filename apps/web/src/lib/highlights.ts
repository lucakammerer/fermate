export interface Highlight {
  /** The note that keeps it. */
  path: string
  line: number
  page: number
  text: string
}

const plain = (line = "") =>
  line
    .replace(/!?\[\[[^\]]*\]\]/g, "")
    .replace(/\s\^[\w-]+\s*$/, "")
    .replace(/^\s*[-*]\s+/, "")
    .trim()

/** The lines of a note that point to a page of a PDF. Below a card the link has a line of its own. */
export function parseHighlights(md: string, pdf: string, path: string): Highlight[] {
  const lines = md.split(/\r?\n/)
  return lines.flatMap((l, i) => {
    const link = [...l.matchAll(/\[\[([^\]#|]+)#page=(\d+)/g)].find((m) => m[1].split("/").pop()!.toLowerCase() === pdf.toLowerCase())
    if (!link) return []
    const own = plain(l)
    return [{ path, line: own ? i : i - 1, page: Number(link[2]), text: own || plain(lines[i - 1]) }]
  })
}
