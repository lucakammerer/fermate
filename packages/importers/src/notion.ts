import { Files, findDelimiter } from "@fermate/core"
import { type ImportPlan, emptyPlan } from "@fermate/core/node"
import { frontmatter, outsideCode, relink } from "./links"
import { type Source, isNote, text } from "./source"

const ID = /\s+[0-9a-f]{32}(?=$|\.[^./]+$)/i
const PROPERTY = /^([^\s:#>|-][^:]{0,40}): (\S.*)$/

const notionPath = (path: string) =>
  path
    .split("/")
    .map((seg) => seg.replace(ID, "").replace(/^(?=\.\w+$)/, "Untitled"))
    .join("/")

const base = (p: string) => p.split("/").pop()!.replace(/\.md$/i, "")

/** A database page starts with its properties. Without the database it can also be a normal first paragraph. */
function properties(lines: string[], columns?: string[]): [string, string][] | undefined {
  const out: [string, string][] = []
  for (const line of lines) {
    const [, name, value] = PROPERTY.exec(line) ?? []
    if (!name || findDelimiter(value) || value.includes("\uE001")) return undefined
    if (columns ? !columns.includes(name.trim()) : /[.!?]$|\*\*|\$/.test(value)) return undefined
    out.push([name.trim().toLowerCase().replace(/\s+/g, "_"), JSON.stringify(value.trim())])
  }
  return out
}

function convertNotionPage(path: string, md: string, files: Files, columns?: string[]): string {
  return outsideCode(md.replace(/\r\n/g, "\n"), (page) => {
    const body = relink(path, page, files)
    const lines = body.split("\n")
    if (!lines[0].startsWith("# ")) return body
    const from = lines.findIndex((l, i) => i > 0 && l !== "")
    const end = lines.indexOf("", from)
    const props = from < 0 ? undefined : properties(lines.slice(from, end < 0 ? undefined : end), columns)
    if (!props?.length) return body
    const rest = end < 0 ? "" : lines.slice(end).join("\n").replace(/^\n+/, "")
    return `${frontmatter(props)}${lines[0]}\n${rest && `\n${rest}`}`
  })
}

function csvRows(csv: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let quoted = false
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i]
    if (quoted) {
      if (ch === '"' && csv[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ",") {
      row.push(cell)
      cell = ""
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && csv[i + 1] === "\n") i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ""
    } else cell += ch
  }
  if (cell || row.length) rows.push([...row, cell])
  return rows.filter((r) => r.some((c) => c.trim()))
}

function csvToMarkdown(title: string, [head, ...rows]: string[][]): string {
  if (!head) return `# ${title}\n`
  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ")
  return [`# ${title}`, "", `| ${head.map(esc).join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${head.map((_, i) => esc(r[i] ?? "")).join(" | ")} |`), ""].join("\n")
}

export function importNotion(src: Source, into = "Notion"): ImportPlan {
  const plan = emptyPlan()
  const files = new Files(into)
  const paths = [...src.keys()].sort()
  const isCsv = (p: string) => /\.csv$/i.test(p)
  // The other CSV of a database only has what its current view shows.
  const complete = (p: string) => p.replace(/(_all)?\.csv$/i, "_all.csv")
  const tables = paths.filter((p) => isCsv(p) && (p === complete(p) || !src.has(complete(p))))
  for (const p of paths) if (!isCsv(p)) files.add(p, notionPath(p).replace(/\.markdown$/i, ".md"))
  const rows = new Map<string, string[][]>()
  for (const p of tables) {
    const csv = text(p, src.get(p)!, plan)
    const view = p.replace(/_all\.csv$/i, ".csv")
    const md = notionPath(view).replace(/\.csv$/i, ".md")
    files.add(p, csv === undefined ? notionPath(view) : files.has(md) ? md.replace(/\.md$/, " table.md") : md)
    files.alias(view, p)
    if (csv === undefined) plan.files.push({ path: files.path(p), content: src.get(p)! })
    else {
      const table = csvRows(csv)
      const folder = view.replace(/\.csv$/i, "")
      // Newer exports leave the id out of the names of folders.
      for (const f of [folder, folder.replace(ID, "")]) rows.set(f, table)
      plan.files.push({ path: files.path(p), content: csvToMarkdown(base(md), table) })
    }
  }
  for (const p of paths) {
    if (isCsv(p)) continue
    const data = src.get(p)!
    const md = isNote(p) ? text(p, data, plan) : undefined
    const folder = p.slice(0, Math.max(0, p.lastIndexOf("/")))
    plan.files.push({ path: files.path(p), content: md === undefined ? data : convertNotionPage(p, md, files, rows.get(folder)?.[0]) })
  }
  if (paths.some((p) => /\.html$/i.test(p)) && !paths.some(isNote)) plan.warnings.push('This is a HTML export, its pages do not become notes. Export it again in Notion as "Markdown & CSV".')
  return plan
}
