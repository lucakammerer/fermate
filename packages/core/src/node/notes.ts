import { existsSync } from "node:fs"
import { join } from "node:path"
import { maskInline, parseBlocks, splitLines, subtreeEnd } from "../markdown"
import { dayKey } from "../stats"
import { NotFoundError, type Vault } from "./vault"

export interface Preview {
  path: string
  title: string
  markdown: string
}

const stripFrontmatter = (s: string) => s.replace(/^---\r?\n[\s\S]*?\r?\n(---|\.\.\.)\r?\n/, "")

export function preview(vault: Vault, target: string, from?: string, maxLines = 40): Preview {
  const [name, anchor = ""] = target.split("#")
  const path = name ? vault.resolve(name, from) : from
  if (!path || !/\.md$/i.test(path)) throw new NotFoundError(`Not found: ${target}`)
  const source = vault.read(path).content
  const title = vault.files().find((f) => f.path === path)?.title ?? name
  let markdown = stripFrontmatter(source)
  if (anchor.startsWith("^")) {
    const blocks = parseBlocks(source)
    const i = blocks.findIndex((b) => b.id === anchor.slice(1))
    if (i < 0) throw new NotFoundError(`Block not found: ${target}`)
    const lines = source.slice(blocks[i].start, subtreeEnd(blocks, i)).split(/\r?\n/)
    const indent = /^\s*/.exec(lines[0])![0].length
    markdown = lines.map((l) => l.slice(Math.min(indent, /^\s*/.exec(l)![0].length))).join("\n")
  } else if (anchor) {
    const blocks = parseBlocks(source)
    const i = blocks.findIndex((b) => b.kind === "heading" && b.text.trim().toLowerCase() === anchor.trim().toLowerCase())
    if (i >= 0) {
      const level = blocks[i].level
      const end = blocks.findIndex((b, j) => j > i && b.kind === "heading" && b.level <= level)
      markdown = source.slice(blocks[i].start, end < 0 ? source.length : blocks[end].start)
    }
  }
  if (!anchor) markdown = markdown.replace(/^\s*#\s+.*\r?\n/, "")
  const lines = markdown.replace(/\s\^[\w-]+(?=\r?\n|$)/g, "").split(/\r?\n/)
  return { path, title, markdown: lines.slice(0, maxLines).join("\n").trim() + (lines.length > maxLines ? "\n…" : "") }
}

export interface TaggedLine {
  path: string
  title: string
  line: number
  text: string
}

export function tagged(vault: Vault, tag: string): { notes: { path: string; title: string }[]; lines: TaggedLine[] } {
  const want = tag.replace(/^#/, "").toLowerCase()
  const notes: { path: string; title: string }[] = []
  const lines: TaggedLine[] = []
  const re = new RegExp(`(^|[\\s(])#${want.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(?![\\p{L}\\p{N}_/-])`, "iu")
  for (const f of vault.files()) {
    if (f.kind !== "note") continue
    const fileTags = vault.tagsOf(f.path).map((t) => t.toLowerCase())
    if (!fileTags.includes(want)) continue
    const source = vault.read(f.path).content
    let inLine = false
    splitLines(source).forEach((l, i) => {
      if (re.test(maskInline(l))) {
        inLine = true
        lines.push({ path: f.path, title: f.title, line: i, text: l.trim().replace(/\s\^[\w-]+$/, "") })
      }
    })
    if (!inLine) notes.push({ path: f.path, title: f.title })
  }
  return { notes, lines }
}

export function unlinked(vault: Vault, path: string): TaggedLine[] {
  const info = vault.files().find((f) => f.path === path)
  if (!info) return []
  const names = [...new Set([info.title, path.split("/").pop()!.replace(/\.md$/i, "")])].filter((n) => n.length >= 3)
  const linked = new Set(vault.backlinks(path).map((b) => b.path))
  const out: TaggedLine[] = []
  const seen = new Set<string>()
  for (const name of names) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu")
    for (const hit of vault.search(name, 60)) {
      if (hit.path === path || linked.has(hit.path)) continue
      const lines = vault.read(hit.path).content.split(/\r?\n/)
      lines.forEach((l, i) => {
        const key = `${hit.path}:${i}`
        if (seen.has(key) || !re.test(maskInline(l))) return
        seen.add(key)
        const f = vault.files().find((x) => x.path === hit.path)
        out.push({ path: hit.path, title: f?.title ?? hit.path, line: i, text: l.trim().replace(/\s\^[\w-]+$/, "") })
      })
    }
  }
  return out.slice(0, 50)
}

export async function linkMention(vault: Vault, path: string, line: number, target: string): Promise<void> {
  const info = vault.files().find((f) => f.path === target)
  if (!info) throw new NotFoundError(`Not found: ${target}`)
  const names = [info.title, target.split("/").pop()!.replace(/\.md$/i, "")]
  const link = target.split("/").pop()!.replace(/\.md$/i, "")
  await vault.edit(path, (src) => {
    const lines = splitLines(src)
    const l = lines[line]
    if (l === undefined) return src
    const masked = maskInline(l)
    for (const name of names) {
      const m = new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").exec(masked)
      if (!m) continue
      const found = l.slice(m.index, m.index + m[0].length)
      lines[line] = `${l.slice(0, m.index)}[[${link}${found === link ? "" : `|${found}`}]]${l.slice(m.index + m[0].length)}`
      return lines.join("")
    }
    return src
  })
}

export function fillTemplate(template: string, title: string, now = new Date()): string {
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`
  return template.replace(/\{\{\s*date\s*\}\}/g, dayKey(now)).replace(/\{\{\s*time\s*\}\}/g, time).replace(/\{\{\s*title\s*\}\}/g, title)
}

export async function dailyNote(vault: Vault, date = vault.now()): Promise<string> {
  const day = dayKey(date)
  const path = `Daily/${day}.md`
  if (existsSync(join(vault.root, path))) return path
  const template = vault.files().find((f) => /^templates\/daily\.md$/i.test(f.path))
  const body = template ? fillTemplate(vault.read(template.path).content, day, date) : `# ${day}\n\n- `
  await vault.write(path, body, null)
  return path
}

export async function saveAttachment(vault: Vault, name: string, data: Uint8Array): Promise<string> {
  const clean = name.replace(/[\\/:*?"<>|#^[\]]/g, "-").replace(/\s+/g, " ").trim() || "file"
  const dot = clean.lastIndexOf(".")
  const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ""]
  let path = `Attachments/${clean}`
  for (let i = 2; existsSync(join(vault.root, path)); i++) path = `Attachments/${stem} ${i}${ext}`
  await vault.writeBinary(path, data)
  return path
}
