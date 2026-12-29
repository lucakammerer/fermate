import { APP_NAME, Files, literal, shortened, wikilink } from "@fermate/core"
import { type ImportPlan, emptyPlan } from "@fermate/core/node"
import { outsideCode, relink } from "./links"
import { type Source, isNote, text } from "./source"

const ITEM = /^\s*([-*+]|\d+[.)])\s/

const remnoteText = (input: string): string =>
  outsideCode(input.replace(/\r\n/g, "\n"), (page) =>
    page
      .split("\n")
      .map((l) => {
        if (!l.trim()) return ""
        const indent = /^\s*/.exec(l)![0].replace(/\t/g, "  ")
        const body = l.trim()
        return ITEM.test(l) || body.startsWith("\uE000") ? `${indent}${body}` : `${indent}- ${body}`
      })
      .join("\n")
      .replace(/\n{3,}/g, "\n\n"),
  )

const remnoteMarkdown = (path: string, input: string, files: Files): string =>
  outsideCode(input.replace(/\r\n/g, "\n"), (page) => relink(path, page, files).replace(/#\[\[([^\]]+)\]\]/g, (_m, t: string) => (/\s/.test(t) ? `[[${t}]]` : `#${t}`)))

const LOCAL_FILE = "%LOCAL_FILE%"

interface Rem {
  _id: string
  key?: unknown[]
  value?: unknown[]
  children?: string[]
  parent?: string | null
  /** 1 is a concept, 2 a descriptor. */
  type?: string
}

interface RichText {
  i?: string
  text?: string
  _id?: string
  url?: string
  iUrl?: string
  b?: boolean
  l?: boolean
  q?: boolean
  code?: boolean
  cId?: string
  textOfDeletedRem?: unknown[]
}

const isList = (x: unknown) => x == null || (Array.isArray(x) && !x.includes(null))

/** Undefined if this is no backup of RemNote or a damaged one. Numbers become text. */
function readRems(data: Uint8Array): Rem[] | undefined {
  try {
    const { docs } = JSON.parse(new TextDecoder().decode(data), (_key, value: unknown) => (typeof value === "number" ? String(value) : value)) as { docs: Rem[] }
    return docs.every((r) => typeof r._id === "string" && [r.key, r.value, r.children].every(isList)) ? docs : undefined
  } catch {
    return undefined
  }
}

class RemnoteJson {
  private byId = new Map<string, Rem>()
  private children = new Map<string, string[]>()
  private linked = new Set<string>()
  private notes: { path: string; rem?: Rem; children: string[] }[] = []
  private noteOf = new Map<string, string>()
  private written = new Set<string>()
  private names = new Map<string, string>()
  private unknown = 0

  constructor(
    private name: string,
    rems: Rem[],
    private src: Source,
    private files: Files,
    private plan: ImportPlan,
  ) {
    for (const r of rems) this.byId.set(r._id, r)
    rems = [...this.byId.values()]
    for (const r of rems) this.children.set(r._id, (r.children ?? []).filter((id) => this.byId.has(id)))
    const listed = new Set([...this.children.values()].flat())
    for (const r of rems) if (r.parent && !listed.has(r._id)) this.children.get(r.parent)?.push(r._id)
    for (const p of rems.flatMap((r) => [...(r.key ?? []), ...(r.value ?? [])]) as RichText[]) if (p.i === "q" && p._id) this.linked.add(p._id)
  }

  private notePath(id: string): string {
    return `${this.name}#${id}`
  }

  /** The text of a rem without its format. Rems can name each other, so a name in it is shortened and ends after five. */
  private plain(id: string, depth = 0): string {
    const place = `${depth} ${id}`
    const known = this.names.get(place)
    if (known !== undefined) return known
    const parts = (this.byId.get(id)?.key ?? []) as (string | RichText)[]
    const name = parts
      .map((p) => (typeof p === "string" ? p : p.i === "q" && p._id ? (depth < 5 ? shortened(this.plain(p._id, depth + 1)) : "") : (p.text ?? "")))
      .join("")
      .replace(/\s+/g, " ")
      .trim()
    this.names.set(place, name)
    return name
  }

  private link(p: RichText): string {
    const id = p._id!
    const name = this.plain(id)
    const path = this.noteOf.get(id)
    if (!path) return name ? `[[${name}]]` : this.richText(p.textOfDeletedRem) || `[[${id}]]`
    const isNote = path === this.notePath(id)
    return wikilink(`${this.files.link(this.files.find(path)!)}${isNote ? "" : `#^${remId(id)}`}`, name)
  }

  private media(url: string): string {
    const file = url.startsWith(LOCAL_FILE) ? url.slice(LOCAL_FILE.length) : url
    if (file === url) return `![](${url})`
    const source = [...this.src.keys()].find((k) => (k === file || k.endsWith(`/${file}`)) && this.files.find(k))
    return source ? wikilink(this.files.link(this.files.find(source)!), "", true) : `![](${file})`
  }

  private richText(content: unknown[] | undefined): string {
    const parts = ((isList(content) && content) || []) as (string | RichText)[]
    const clozes = parts.flatMap((p) => (typeof p !== "string" && p.cId ? [p.cId] : []))
    const groups = [...new Set(clozes)]
    return parts
      .map((p) => {
        if (typeof p === "string") return literal(p)
        const hide = (t: string) => (p.cId ? `{{${groups.length < clozes.length ? `c${groups.indexOf(p.cId) + 1}::` : ""}${t}}}` : t)
        if (p.i === "q" && p._id) return hide(this.link(p))
        if (p.url) return hide(p.i === "i" || p.url.startsWith(LOCAL_FILE) ? this.media(p.url) : `[${p.text ?? p.i ?? ""}](${p.url})`)
        // The delimiter between front and back.
        if (p.i === "s") return ""
        if (p.text === undefined) this.unknown++
        const [, before, inner, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(p.text ?? "")!
        if (!inner) return before
        let t = p.i === "x" ? `$${inner}$` : p.code || p.q ? `\`${inner}\`` : literal(inner)
        if (p.b) t = `**${t}**`
        if (p.l) t = `*${t}*`
        if (p.iUrl) t = `[${t}](${p.iUrl})`
        return `${before}${hide(t)}${after}`
      })
      .join("")
      .replace(/\s*\n\s*/g, " ")
      .trim()
  }

  private line(r: Rem): string {
    const front = this.richText(r.key)
    const back = this.richText(r.value)
    const delim = r.type === "1" ? "::" : r.type === "2" ? ";;" : ">>"
    const id = this.linked.has(r._id) ? ` ^${remId(r._id)}` : ""
    return `- ${back ? `${front} ${delim} ${back}` : front}${id}`.trimEnd()
  }

  private place(ids: string[], path: string): void {
    const left = [...ids]
    for (let id = left.pop(); id !== undefined; id = left.pop()) {
      if (this.noteOf.has(id)) continue
      this.noteOf.set(id, path)
      for (const child of this.children.get(id)!) left.push(child)
    }
  }

  private outline(ids: string[], out: string[]): void {
    const left = ids.map((id) => ({ id, depth: 0 })).reverse()
    for (let next = left.pop(); next; next = left.pop()) {
      const { id, depth } = next
      if (this.written.has(id)) continue
      this.written.add(id)
      const line = this.line(this.byId.get(id)!)
      const children = this.children.get(id)!
      if (line !== "-" || children.length) out.push(`${"  ".repeat(depth)}${line}`)
      for (const child of children.toReversed()) left.push({ id: child, depth: depth + 1 })
    }
  }

  convert(): void {
    const tops = [...this.byId.values()].filter((r) => !r.parent || !this.byId.has(r.parent))
    const loose: string[] = []
    for (const r of tops) {
      if (!this.children.get(r._id)!.length) {
        loose.push(r._id)
        continue
      }
      const path = this.notePath(r._id)
      this.files.add(path, `${this.plain(r._id).replace(/\//g, "-") || "Untitled"}.md`)
      this.notes.push({ path, rem: r, children: this.children.get(r._id)! })
    }
    if (loose.length) {
      this.files.add(this.name, "Loose rems.md")
      this.notes.push({ path: this.name, children: loose })
    }
    for (const n of this.notes) {
      if (n.rem) this.noteOf.set(n.rem._id, n.path)
      this.place(n.children, n.path)
    }
    for (const n of this.notes) {
      const lines: string[] = []
      // The title has only the text of the rem.
      if (n.rem?.value?.length || (n.rem?.key as RichText[] | undefined)?.some((p) => p.i === "i")) lines.push(this.line(n.rem!))
      this.outline(n.children, lines)
      const title = n.rem ? literal(this.plain(n.rem._id)) : "Loose rems"
      if (!lines.length && (!n.rem || (!title && !this.linked.has(n.rem._id)))) continue
      this.plan.files.push({ path: this.files.path(n.path), content: `${[`# ${title || "Untitled"}`, ...(lines.length ? ["", ...lines] : [])].join("\n")}\n` })
    }
    const lost = this.byId.size - this.noteOf.size
    if (lost) this.plan.warnings.push(`${lost} rems of ${this.name} belong to no document and are missing.`)
    if (this.unknown) this.plan.warnings.push(`${this.unknown} places of ${this.name} have content that ${APP_NAME} does not know, like a portal. It is missing.`)
  }
}

const remId = (id: string) => `rn-${id.replace(/[^A-Za-z0-9-]/g, (c) => `-${c.charCodeAt(0)}`)}`

export function importRemnote(src: Source, into = "RemNote"): ImportPlan {
  const plan = emptyPlan()
  const files = new Files(into)
  const backups: RemnoteJson[] = []
  const paths = [...src.keys()].sort()
  const isJson = (p: string) => /\.json$/i.test(p)
  for (const path of paths) if (!isJson(path)) files.add(path, path.replace(/\.(txt|markdown)$/i, ".md"))
  for (const path of paths) {
    const data = src.get(path)!
    if (isJson(path)) {
      const rems = readRems(data)
      if (rems) backups.push(new RemnoteJson(path, rems, src, files, plan))
      else plan.warnings.push(`Could not read ${path} as a RemNote JSON export`)
      continue
    }
    const content = /\.txt$/i.test(path) || isNote(path) ? text(path, data, plan) : undefined
    if (content === undefined) plan.files.push({ path: files.path(path), content: data })
    else plan.files.push({ path: files.path(path), content: /\.txt$/i.test(path) ? `${remnoteText(content).trimEnd()}\n` : remnoteMarkdown(path, content, files) })
  }
  for (const b of backups) b.convert()
  return plan
}
