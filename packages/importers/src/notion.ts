import { findDelimiter } from "@gyrus/core"
import { type ImportPlan, emptyPlan } from "@gyrus/core/node"
import { type Source, isNote, join2, text } from "./source"

const ID = /\s+[0-9a-f]{32}(?=$|\.[^./]+$)/i

export const notionPath = (path: string) =>
  path
    .split("/")
    .map((seg) => seg.replace(ID, "").replace(/[:*?"<>|]/g, "-").trim())
    .join("/")

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/") + 1) : "")

function resolve(from: string, href: string): string {
  const parts = (dirOf(from) + href).split("/")
  const out: string[] = []
  for (const p of parts) {
    if (p === "..") out.pop()
    else if (p !== ".") out.push(p)
  }
  return out.join("/")
}

const base = (p: string) => p.split("/").pop()!.replace(/\.md$/i, "")

export function convertNotionPage(path: string, md: string): string {
  let body = md.replace(/\r\n/g, "\n")
  body = body.replace(/(!?)\[([^\]]*)\]\(([^)\s]+)\)/g, (m, bang: string, label: string, href: string) => {
    if (/^[a-z]+:/i.test(href) || href.startsWith("#")) return m
    let target: string
    try {
      target = notionPath(resolve(path, decodeURIComponent(href)))
    } catch {
      return m
    }
    if (/\.md$/i.test(target)) {
      const name = base(target)
      return label && label !== name ? `[[${name}|${label}]]` : `[[${name}]]`
    }
    if (/\.csv$/i.test(target)) return `[[${base(target.replace(/\.csv$/i, ".md"))}]]`
    return bang ? `![[${target.split("/").pop()}]]` : `[[${target.split("/").pop()}|${label}]]`
  })
  const lines = body.split("\n")
  if (lines[0]?.startsWith("# ")) {
    let j = 1
    while (lines[j] === "") j++
    const props: string[] = []
    while (j < lines.length && /^[^\s:#>|-][^:]{0,40}: \S/.test(lines[j]) && !findDelimiter(lines[j].slice(lines[j].indexOf(": ") + 2))) props.push(lines[j++])
    if (props.length) {
      const fm = props.map((p) => {
        const [k, ...v] = p.split(": ")
        return `${k.trim().toLowerCase().replace(/\s+/g, "_")}: ${JSON.stringify(v.join(": ").trim())}`
      })
      return `---\n${fm.join("\n")}\n---\n${[lines[0], ...lines.slice(j)].join("\n").replace(/\n{3,}/g, "\n\n")}`
    }
  }
  return body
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

export function csvToMarkdown(title: string, csv: string): string {
  const [head, ...rows] = csvRows(csv.replace(/^\uFEFF/, ""))
  if (!head) return `# ${title}\n`
  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ")
  return [`# ${title}`, "", `| ${head.map(esc).join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${head.map((_, i) => esc(r[i] ?? "")).join(" | ")} |`), ""].join("\n")
}

export function importNotion(src: Source, into = "Notion"): ImportPlan {
  const plan = emptyPlan()
  const notes = new Set([...src.keys()].filter(isNote).map(notionPath))
  for (const [path, data] of src) {
    const target = notionPath(path)
    if (isNote(path)) plan.files.push({ path: join2(into, target), content: convertNotionPage(path, text(data)) })
    else if (/\.csv$/i.test(path)) {
      if (/_all\.csv$/i.test(path)) continue
      const md = target.replace(/\.csv$/i, ".md")
      const dest = notes.has(md) ? md.replace(/\.md$/, " table.md") : md
      plan.files.push({ path: join2(into, dest), content: csvToMarkdown(base(md), text(data)) })
    } else plan.files.push({ path: join2(into, target), content: data })
  }
  return plan
}
