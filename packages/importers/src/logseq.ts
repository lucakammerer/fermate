import { type ImportPlan, emptyPlan } from "@gyrus/core/node"
import { type Source, isNote, join2, text } from "./source"

const PROP = /^(\s*)([A-Za-z][\w-]*):: ?(.*)$/
const DROP = /^(collapsed|card-[\w-]+|heading|background-color|logseq\.[\w.-]+)$/
const blockId = (uuid: string) => `lq-${uuid.replace(/-/g, "").slice(-12)}`

export function logseqPath(path: string): string | undefined {
  const m = /^(pages|journals)\/(.+)\.(md|markdown)$/i.exec(path)
  if (!m) return undefined
  let name = m[2].replace(/%2F/gi, "/").replace(/___/g, "/")
  try {
    name = decodeURIComponent(name)
  } catch {
    // keep names with a literal %
  }
  if (m[1] === "journals") {
    const d = /^(\d{4})_(\d{2})_(\d{2})$/.exec(name)
    name = `Journal/${d ? `${d[1]}-${d[2]}-${d[3]}` : name}`
  }
  return `${name.replace(/[:*?"<>|]/g, "-")}.md`
}

function frontmatterValue(v: string): string {
  const links = [...v.matchAll(/\[\[([^\]]+)\]\]|#(\S+)/g)].map((m) => m[1] ?? m[2])
  if (links.length > 1 || /,/.test(v)) return `[${(links.length ? links : v.split(",")).map((x) => JSON.stringify(x.trim())).join(", ")}]`
  return JSON.stringify((links[0] ?? v).trim())
}

export function convertLogseq(source: string, refs: Map<string, string>): string {
  const lines = source.replace(/\r\n/g, "\n").split("\n")
  const fm: string[] = []
  let i = 0
  while (i < lines.length && PROP.test(lines[i]) && !/^\s/.test(lines[i])) {
    const [, , k, v] = PROP.exec(lines[i])!
    if (!DROP.test(k)) fm.push(`${k === "alias" ? "aliases" : k}: ${frontmatterValue(v)}`)
    i++
  }
  const out: string[] = []
  for (; i < lines.length; i++) {
    const line = lines[i]
    const prop = PROP.exec(line)
    if (prop && out.length && !/^\s*[-*+]\s/.test(line)) {
      const [, , k, v] = prop
      if (k === "id") out[out.length - 1] += ` ^${blockId(v.trim())}`
      else if (!DROP.test(k)) out.push(`${prop[1]}${k}: ${v}`)
      continue
    }
    out.push(line)
  }
  let body = out.join("\n")
  body = body
    .replace(/\{\{embed \(\(([0-9a-f-]{36})\)\)\}\}/g, (_m, u: string) => `![[${refs.get(u) ?? ""}#^${blockId(u)}]]`)
    .replace(/\{\{embed \[\[([^\]]+)\]\]\}\}/g, "![[$1]]")
    .replace(/\(\(([0-9a-f-]{36})\)\)/g, (_m, u: string) => `[[${refs.get(u) ?? ""}#^${blockId(u)}]]`)
    .replace(/\{\{cloze:? ?([^}]+)\}\}/g, "{{$1}}")
    .replace(/#\[\[([^\]]+)\]\]/g, (_m, t: string) => (/\s/.test(t) ? `[[${t}]]` : `#${t}`))
    .replace(/^(\s*[-*+]\s+)(TODO|LATER|NOW|DOING) /gm, "$1[ ] ")
    .replace(/^(\s*[-*+]\s+)DONE /gm, "$1[x] ")
  body = body.replace(/^(\s*[-*+]\s+)(.*?)\s*#card\b(.*)$/gm, (_m, lead: string, before: string, after: string) => {
    const t = `${before}${after}`.replace(/\s+(\^[\w-]+)?$/, "").trimEnd()
    const id = /\s(\^[\w-]+)\s*$/.exec(`${before}${after}`)?.[1]
    const hasCard = /(>>|<<|<>|::|;;|\{\{)/.test(t)
    return `${lead}${hasCard ? t : `${t} >>>`}${id ? ` ${id}` : ""}`
  })
  return `${fm.length ? `---\n${fm.join("\n")}\n---\n` : ""}${body.replace(/\n+$/, "")}\n`
}

export function importLogseq(src: Source, into = "Logseq"): ImportPlan {
  const plan = emptyPlan()
  const refs = new Map<string, string>()
  for (const [path, data] of src) {
    const target = logseqPath(path)
    if (!target) continue
    for (const m of text(data).matchAll(/^\s*id:: ([0-9a-f-]{36})\s*$/gm)) refs.set(m[1], target.replace(/\.md$/, ""))
  }
  for (const [path, data] of src) {
    if (path.startsWith("logseq/")) continue
    const target = logseqPath(path)
    if (target) plan.files.push({ path: join2(into, target), content: convertLogseq(text(data), refs) })
    else if (path.startsWith("assets/")) plan.files.push({ path: join2(into, path), content: data })
    else if (/\.org$/i.test(path)) plan.warnings.push(`Skipped org-mode file ${path}`)
    else if (isNote(path)) plan.files.push({ path: join2(into, path), content: convertLogseq(text(data), refs) })
  }
  if (!plan.files.length) plan.warnings.push("No Logseq pages found. Point the importer at the graph folder that contains pages/ and journals/.")
  return plan
}
