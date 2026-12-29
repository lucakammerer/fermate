import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { type BlockKind, UNSPACED, basename, headingAt, isProse, maskInline, maskUnlinkable, maskedTags, parseBlocks, splitLines, subtreeEnd, withoutId } from "../markdown"
import { dayKey } from "../stats"
import { ConflictError, ifPresent } from "./fs"
import { NotFoundError, type Vault } from "./vault"

export interface Preview {
  path: string
  title: string
  markdown: string
}

const PREVIEW_LINES = 40
const LETTER = `[[\\p{L}\\p{N}]--[${UNSPACED}]]`
/** Finds a name as whole words. One in Chinese or Japanese can stand right next to other letters. */
const wordRe = (name: string) =>
  new RegExp(`(?:(?<!${LETTER}\\p{M}*)|(?=[${UNSPACED}]))${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:(?!${LETTER})|(?<=[${UNSPACED}]))(?!\\p{M})`, "iv")

export function preview(vault: Vault, target: string, from?: string): Preview {
  const { path, anchor: rest } = vault.lead(target, from) ?? { path: "", anchor: "" }
  if (!/\.md$/i.test(path)) throw new NotFoundError(`Not found: ${target}`)
  const anchor = rest.slice(1)
  const source = vault.read(path).content
  const title = vault.files().find((f) => f.path === path)?.title ?? basename(path)
  const blocks = parseBlocks(source)
  let start = blocks[0]?.kind === "frontmatter" ? blocks[0].end : 0
  let end = source.length
  let indent = 0
  if (anchor.startsWith("^")) {
    const i = blocks.findIndex((b) => b.id === anchor.slice(1))
    if (i < 0) throw new NotFoundError(`Block not found: ${target}`)
    start = blocks[i].start
    end = subtreeEnd(blocks, i)
    indent = /^\s*/.exec(source.slice(start, end).split("\n", 1)[0])![0].length
  } else if (anchor) {
    const i = headingAt(blocks, anchor)
    if (i >= 0) {
      start = blocks[i].end
      end = blocks.find((b, j) => j > i && b.kind === "heading" && b.level <= blocks[i].level)?.start ?? end
    }
  } else {
    const first = blocks.find((b) => b.kind !== "frontmatter" && b.kind !== "blank")
    if (first?.kind === "heading" && first.level === 1) start = first.end
  }
  const shown = blocks.filter((b) => b.start >= start && b.end <= end).map((b) => withoutId(source, b))
  const text = shown.join("").split(/\r?\n/).map((l) => l.slice(Math.min(indent, /^\s*/.exec(l)![0].length)))
  const lines = text.join("\n").trim().split("\n")
  return { path, title, markdown: lines.slice(0, PREVIEW_LINES).join("\n").trim() + (lines.length > PREVIEW_LINES ? "\n…" : "") }
}

export interface TaggedLine {
  path: string
  title: string
  line: number
  text: string
}

/** The lines in which links and tags count, with what hides them masked. */
function proseLines(source: string, mask = maskInline): { kind: BlockKind; line: number; start: number; text: string; masked: string }[] {
  return parseBlocks(source)
    .filter(isProse)
    .flatMap((b) => {
      const { kind, line, start, end } = b
      const shown = splitLines(withoutId(source, b))
      const block = source.slice(start, end)
      const masked = mask(block)
      let at = 0
      return splitLines(block).map((text, i) => {
        const from = at
        at += text.length
        return { kind, line: line + i, start: start + from, text: (shown[i] ?? "").trim(), masked: masked.slice(from, at) }
      })
    })
}

export function tagged(vault: Vault, tag: string): { notes: { path: string; title: string }[]; lines: TaggedLine[] } {
  const want = tag.replace(/^#/, "").normalize("NFC").toLowerCase()
  const isMeant = (t: string) => t.toLowerCase() === want
  const notes: { path: string; title: string }[] = []
  const lines: TaggedLine[] = []
  for (const { path, title } of vault.files()) {
    if (!vault.tagsOf(path).some(isMeant)) continue
    // Another program may have deleted the note a moment ago.
    const source = ifPresent(() => readFileSync(join(vault.root, path), "utf8"))
    if (source === undefined) continue
    const found = proseLines(source).filter((l) => maskedTags(l.masked).some(isMeant))
    if (!found.length) notes.push({ path, title })
    for (const { line, text } of found) lines.push({ path, title, line, text })
  }
  return { notes, lines }
}

/** The names under which other notes may mention this one, but not very short ones and none that `[[...]]` cannot hold. */
const names = (title: string, path: string) =>
  /[\]|]/.test(path) ? [] : [...new Set([title, basename(path)].map((n) => n.normalize("NFC")))].filter((n) => !n.includes("]") && (n.length >= 3 || TWO_UNSPACED.test(n)))
const TWO_UNSPACED = new RegExp(`[${UNSPACED}]{2}`, "u")

/** In a table the `|` of a link would start a new cell, and other links name a heading by its text. */
const linkable = (source: string) => proseLines(source, maskUnlinkable).filter((l) => l.kind !== "table" && l.kind !== "heading")

export function unlinked(vault: Vault, path: string): TaggedLine[] {
  const info = vault.files().find((f) => f.path === path)
  if (!info) return []
  const mentions = names(info.title, path)
  const words = mentions.map(wordRe)
  const linked = new Set(vault.backlinks(path).map((b) => b.path))
  const notes = new Map(mentions.flatMap((name) => vault.notesWith(name)).map((note) => [note.path, note.title]))
  const out: TaggedLine[] = []
  for (const [note, title] of notes) {
    if (out.length >= 50) break
    if (note === path || linked.has(note)) continue
    const source = ifPresent(() => readFileSync(join(vault.root, note), "utf8")) ?? ""
    const found = linkable(source).filter((l) => words.some((re) => re.test(l.masked.normalize("NFC"))))
    for (const { line, text } of found) out.push({ path: note, title, line, text })
  }
  return out.slice(0, 50)
}

/** How long the start of a text is that is `composed` in NFC. */
function lengthOf(text: string, composed: string): number {
  let length = 0
  while (length < text.length && text.slice(0, length).normalize("NFC") !== composed) length++
  return length
}

export async function linkMention(vault: Vault, path: string, line: number, target: string): Promise<void> {
  await vault.edit(path, (src) => {
    const info = vault.files().find((f) => f.path === target)
    if (!info) throw new NotFoundError(`Not found: ${target}`)
    const name = basename(target).normalize("NFC")
    const link = vault.resolve(name, path) === target ? name : target.replace(/\.md$/i, "")
    const place = linkable(src).find((l) => l.line === line)
    if (!place) return src
    const composed = place.masked.normalize("NFC")
    for (const mention of names(info.title, target)) {
      const m = wordRe(mention).exec(composed)
      if (!m) continue
      const [start, end] = [m.index, m.index + m[0].length].map((at) => place.start + lengthOf(place.masked, composed.slice(0, at)))
      const found = src.slice(start, end)
      return `${src.slice(0, start)}[[${found.normalize("NFC") === link ? found : `${link}|${found}`}]]${src.slice(end)}`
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
  await vault.write(path, body, null).catch((e) => {
    // Another program was faster.
    if (!(e instanceof ConflictError)) throw e
  })
  return path
}

export async function saveAttachment(vault: Vault, name: string, data: Uint8Array): Promise<string> {
  const clean = name.replace(/[\\/:*?"<>|#^[\]]/g, "-").replace(/\s+/g, " ").trim() || "file"
  let path = `Attachments/${clean}`
  const find = () => {
    for (let i = 2; existsSync(join(vault.root, path)); i++) path = `Attachments/${clean.replace(/(\.[^.]+)?$/, ` ${i}$1`)}`
    return path
  }
  await vault.writeBinary(find, data)
  return path
}
