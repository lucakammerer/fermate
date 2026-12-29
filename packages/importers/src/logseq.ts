import { APP_NAME, Files, hasCloze, literal, maskInline, wikilink } from "@fermate/core"
import { type ImportPlan, emptyPlan } from "@fermate/core/node"
import { frontmatter, outsideCode, relink } from "./links"
import { type Source, isNote, text } from "./source"

const BULLET = /^(\s*)([-*+])(?:[ \t]+(.*)|)$/
const PROP = /^([^\s:#[\](){}"'`,]+)::(?: +(.*)|)$/
const DROP = /^(id|collapsed|card-[\w-]+|heading|background-color|logseq\.[\w.-]+)$/
const CARD = /(?:^|[ \t]+)(?:#card|#?\[\[card\]\])(?=$|[\s.,;:!?])/m
const UUID = "[0-9a-f]{8}-[0-9a-f-]{27}"
const blockId = (uuid: string) => `lq-${uuid.replace(/-/g, "").slice(-12)}`
const lower = (name: string) => name.normalize("NFC").toLowerCase()

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

function journalTitle(format: string, year: string, month: string, day: string): string {
  const d = Number(day)
  const name = MONTHS[Number(month) - 1] ?? ""
  const weekday = DAYS[new Date(Date.UTC(Number(year), Number(month) - 1, d)).getUTCDay()] ?? ""
  const end = d > 10 && d < 14 ? "th" : (["th", "st", "nd", "rd"][d % 10] ?? "th")
  const parts: Record<string, string> = { yyyy: year, yy: year.slice(2), MMMM: name, MMM: name.slice(0, 3), MM: month, M: `${Number(month)}`, dd: day, d: `${d}`, do: `${d}${end}`, EEEE: weekday }
  return format.replace(/'([^']*)'|yyyy|yy|M{1,4}|do|dd?|E{1,4}/g, (m, quoted?: string) => quoted ?? parts[m] ?? weekday.slice(0, 3))
}

const decodeName = (name: string) =>
  name.replace(/(?:%[0-9a-f]{2})+/gi, (m) => {
    try {
      return decodeURIComponent(m)
    } catch {
      return m
    }
  })

interface Graph {
  files: Files
  /** The file of each page by its name. */
  pages: Map<string, string>
  /** The file of each block that has an id. */
  blocks: Map<string, string>
  warn: { schedules: number; split: number }
}

function frontmatterValue(name: string, value: string): string {
  const plain = (s: string) => s.trim().replace(/^#?\[\[(.*)\]\]$|^#(\S+)$/, (_m, page?: string, tag?: string) => page ?? tag ?? "")
  const isList = /^(tags|alias(es)?)$/.test(name) || /^\s*(#?\[\[[^\]]+\]\]|#[^\s,]+)(\s*,\s*(#?\[\[[^\]]+\]\]|#[^\s,]+))+\s*$/.test(value)
  if (!isList) return JSON.stringify(value.trim())
  const items = (value.match(/(?:\[\[[^\]]*\]\]|[^,])+/g) ?? []).map(plain).filter(Boolean)
  return items.length === 1 ? JSON.stringify(items[0]) : `[${items.map((x) => JSON.stringify(x)).join(", ")}]`
}

function inline(path: string, body: string, graph: Graph): string {
  const { files, pages, blocks } = graph
  const page = (name: string, label = "", embed = false) => {
    const source = pages.get(lower(name.trim()))
    const target = source && files.find(source)
    if (!target) return undefined
    const link = files.link(target)
    const isFound = lower(target.replace(/\.md$/, "")) === lower(name.trim()) && !link.includes("/")
    return wikilink(isFound ? name.trim() : link, label || name.trim(), embed)
  }
  const block = (uuid: string, label = "", embed = false) => {
    const source = blocks.get(uuid)
    if (!source) return undefined
    const target = files.find(source)!
    const link = files.link(target)
    // With its namespace, as in Logseq.
    return wikilink(`${link.includes("/") ? link : target.replace(/\.md$/, "")}#^${blockId(uuid)}`, label, embed)
  }
  return relink(path, body.replace(/(\]\([^)\n]*\))\{:[^}\n]*\}/g, "$1"), files)
    .replace(new RegExp(`\\{\\{embed \\(\\((${UUID})\\)\\)\\}\\}`, "g"), (m, u: string) => block(u, "", true) ?? m)
    .replace(/\{\{embed \[\[([^\]]+)\]\]\}\}/g, (_m, name: string) => page(name, "", true) ?? `![[${name}]]`)
    .replace(new RegExp(`\\[([^\\]\\n]*)\\]\\(\\(\\((${UUID})\\)\\)\\)`, "g"), (m, label: string, u: string) => block(u, label) ?? m)
    .replace(new RegExp(`\\(\\((${UUID})\\)\\)`, "g"), (m, u: string) => block(u) ?? m)
    .replace(/\[([^\]\n]*)\]\(\[\[([^\]\n]+)\]\]\)/g, (_m, label: string, name: string) => page(name, label) ?? wikilink(name, label))
    .replace(/(?<!!)(#?)\[\[([^\]\n|]+)\]\]/g, (m, tag: string, name: string) => {
      if (name.toLowerCase() === "card") return m
      if (tag && /^[\p{L}\p{N}_/-]+$/u.test(name)) return `#${name}`
      return page(name) ?? `[[${name}]]`
    })
    .replace(/\{\{cloze:? ?([\s\S]+?)\}\}(?!\})/g, (_m, t: string) => {
      // In a formula it starts a new line.
      const at = maskInline(t).indexOf("\\\\")
      const hint = at < 0 ? "" : t.slice(at + 2).trim()
      return `{{${(at < 0 ? t : t.slice(0, at)).trim()}}}${hint && ` (${hint})`}`
    })
    .replace(/\{\{(?:video|youtube|tweet|twitter|bilibili|vimeo) (https?:\/\/[^\s}]+)\s*\}\}/g, "$1")
    // Fermate would hide the text of any other macro on a card.
    .replace(/\{\{(?:query|function|renderer|namespace|embed|youtube-timestamp|zotero-[\w-]+|video|youtube|tweet)\b[^\n]*?\}\}+/g, "`$&`")
    .replace(/^(\s*[-*+]\s+)(TODO|LATER|NOW|DOING) /gm, "$1[ ] ")
    .replace(/^(\s*[-*+]\s+)DONE /gm, "$1[x] ")
}

function convertBlock(lead: string, marker: string, own: string[], hasChildren: boolean, warn: Graph["warn"]): string {
  let id = ""
  let isScheduled = false
  const lines = own.flatMap((line) => {
    const [, name, value = ""] = PROP.exec(line.trim()) ?? []
    if (name === undefined) return [line]
    if (name === "id") id = ` ^${blockId(value.trim())}`
    if (name === "card-repeats") isScheduled = Number(value) > 0
    return DROP.test(name) ? [] : [`${/^\s*/.exec(line)![0]}${name}: ${value}`]
  })
  if (!lines.length) lines.push("")
  lines[0] = lines[0].trimStart()
  const cut = lines.findIndex((l, i) => i > 0 && (!l.trim() || l.trimStart().startsWith("\uE000")))
  const rest = cut < 0 ? [] : lines.splice(cut)
  let body = lines.join("\n")
  if (CARD.test(body)) {
    body = body.replace(new RegExp(CARD, "gm"), "").trimStart()
    if (!hasCloze(body)) {
      body = `${literal(body).trimEnd()} >>>`
      if (hasChildren && rest.some((l) => l.trim())) warn.split++
    }
    if (isScheduled) warn.schedules++
  } else if (CARD.test(rest.join("\n"))) warn.split++
  // The id of a block that starts with code belongs behind the fence.
  body = body.startsWith("\uE000") ? `${id && `\uE003${id}\uE003`}${body}` : body + id
  return [`${lead}${marker} ${body}`.trimEnd(), ...rest].join("\n")
}

function convertLogseq(path: string, source: string, graph: Graph): string {
  const converted = outsideCode(source.replace(/\r\n/g, "\n"), (page) => {
    const lines = page.split("\n")
    const props: [string, string][] = []
    // In older graphs the properties of the page are its first block.
    const first = Math.max(0, lines.findIndex((l) => l.trim()))
    const bullet = BULLET.exec(lines[first])
    const isBlock = PROP.test(bullet?.[3] ?? "")
    let start = first
    for (; start < lines.length; start++) {
      const line = isBlock ? (start === first ? bullet![3] : lines[start].trim()) : lines[start]
      const [, name, value = ""] = PROP.exec(line) ?? []
      if (name === undefined) break
      if (!DROP.test(name)) props.push([name === "alias" ? "aliases" : name, frontmatterValue(name, value)])
    }
    // A block with a text of its own is no list of properties.
    const isText = isBlock && Boolean(lines[start]?.trim()) && !BULLET.test(lines[start])
    if (isText) props.length = 0
    const body = inline(path, lines.slice(start === first || isText ? 0 : start).join("\n"), graph).split("\n")
    const out: string[] = []
    for (let at = 0; at < body.length; ) {
      const block = BULLET.exec(body[at])
      if (!block) {
        out.push(body[at++])
        continue
      }
      let end = at + 1
      while (end < body.length && !BULLET.test(body[end])) end++
      const hasChildren = end < body.length && BULLET.exec(body[end])![1].length > block[1].length
      out.push(convertBlock(block[1], block[2], [block[3] ?? "", ...body.slice(at + 1, end)], hasChildren, graph.warn))
      at = end
    }
    return `${frontmatter(props)}${out.join("\n").replace(/\n+$/, "")}\n`
  })
  return converted.replace(/\uE003([^\uE003]*)\uE003([^\n]*)/g, "$2$1")
}

export function importLogseq(src: Source, into = "Logseq"): ImportPlan {
  const plan = emptyPlan()
  const files = new Files(into)
  const graph: Graph = { files, pages: new Map(), blocks: new Map(), warn: { schedules: 0, split: 0 } }
  const config = src.get("logseq/config.edn")
  const format = /^[^;\n]*:journal\/page-title-format\s+"([^"]+)"/m.exec(config ? new TextDecoder().decode(config) : "")?.[1] ?? "MMM do, yyyy"
  const notes = new Map<string, string>()
  const titles = new Map<string, string>()
  for (const path of [...src.keys()].sort()) {
    if (path.startsWith("logseq/")) continue
    const content = isNote(path) ? text(path, src.get(path)!, plan) : undefined
    if (/\.org$/i.test(path)) plan.warnings.push(`${path} is an org-mode file and is copied without changes.`)
    if (/^whiteboards\//.test(path)) plan.warnings.push(`${path} is a whiteboard and is copied without changes.`)
    const [, folder, file] = /^(pages|journals)\/(.+)\.(?:md|markdown)$/i.exec(path) ?? []
    if (content !== undefined) notes.set(path, content)
    if (!folder) {
      files.add(path, path.replace(/\.markdown$/i, ".md"))
      continue
    }
    const name = decodeName(file.replace(/___/g, "/"))
    const day = folder.toLowerCase() === "journals" ? /^(\d{4})[_-](\d\d)[_-](\d\d)$/.exec(name) : null
    files.add(path, folder.toLowerCase() === "journals" ? `Journal/${day ? day.slice(1).join("-") : name}.md` : `${name}.md`)
    const title = /^(?:\s*[-*+] )?title:: *(.+?) *\r?$/m.exec((content ?? "").split(/\n\s*\n/, 1)[0])?.[1]
    if (title) titles.set(lower(title), path)
    graph.pages.set(lower(day ? journalTitle(format, day[1], day[2], day[3]) : name), path)
  }
  for (const [title, path] of titles) graph.pages.set(title, path)
  for (const [path, content] of notes) {
    for (const m of content.matchAll(new RegExp(`^\\s*(?:[-*+]\\s+)?id:: (${UUID})\\s*$`, "gm"))) graph.blocks.set(m[1], path)
  }
  for (const [path, data] of src) {
    if (path.startsWith("logseq/")) continue
    const content = notes.get(path)
    plan.files.push({ path: files.path(path), content: content === undefined ? data : convertLogseq(path, content, graph) })
  }
  if (graph.warn.schedules) plan.warnings.push(`${graph.warn.schedules} cards start again as new cards, because Logseq keeps no log of their reviews.`)
  if (graph.warn.split) plan.warnings.push(`${graph.warn.split} cards have an empty line or code before their answer, so ${APP_NAME} does not find the answer.`)
  if (!graph.pages.size && !notes.size) plan.warnings.push("No Logseq pages found. Point the importer at the graph folder that contains pages/ and journals/.")
  return plan
}
