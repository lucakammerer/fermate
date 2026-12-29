import { maskInline } from "./markdown"

const MAX_BYTES = 200
const SIGNS = [">>", "<<", "<>", "::", ";;", "{{"]

/** A file or folder name that every system accepts, that Fermate does not hide and that fits into a wikilink. */
export function safeName(name: string): string {
  let safe = name
    .normalize("NFC")
    .replace(/[\\/:*?"<>|#^[\]\p{Cc}]/gu, "-")
    .trim()
    .replace(/^\./, "-")
    .replace(/[. ]+$/, "")
    .replace(/^(con|prn|aux|nul|com\d|lpt\d|node_modules)(?=\.|$)/i, "$1-")
  const ext = /\.\w{1,10}$/.exec(safe)?.[0] ?? ""
  const size = (s: string) => new TextEncoder().encode(s).length
  if (size(safe) > MAX_BYTES) {
    const stem = [...safe.slice(0, safe.length - ext.length)]
    while (size(stem.join("")) + ext.length > MAX_BYTES) stem.pop()
    safe = stem.join("").trimEnd() + ext
  }
  return safe || "Untitled"
}

/** Text from another program, where `std::vector` or `a >> b` makes no card. Code keeps it as it is. */
export function literal(text: string): string {
  let out = ""
  let done = 0
  for (const { 0: word, index } of maskInline(text).matchAll(/[^\s\p{Cc}*]+/gu)) {
    const at = Math.max(...SIGNS.map((s) => word.lastIndexOf(s)))
    if (at < 0) continue
    const end = index + (at + 2 < word.length && /[.,?!:]$/.test(word) ? word.length - 1 : word.length)
    out += `${text.slice(done, index)}\`${text.slice(index, end)}\``
    done = end
  }
  return out + text.slice(done)
}

export const join2 = (...parts: string[]) => parts.filter(Boolean).join("/").replace(/\/+/g, "/")

const key = (path: string) => path.normalize("NFC")
const lower = (path: string) => key(path).toLowerCase()
const stem = (path: string) => path.replace(/\.md$/i, "")
const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1)

/** Where the files of an export go. Each gets a path of its own, and links find it by its path in the export. */
export class Files {
  private targets = new Map<string, string>()
  private used = new Set<string>()
  private folders = new Set<string>()
  private names = new Map<string, number>()
  /** The first number for each name that may be free. */
  private numbers = new Map<string, number>()

  constructor(private into: string) {}

  has(path: string): boolean {
    return this.used.has(lower(path))
  }

  add(source: string, path: string): void {
    const names = path.split("/").filter(Boolean).map(safeName)
    const name = names.pop() ?? "Untitled"
    let folder = ""
    // Without its id, a page can have the name of an attachment without an extension.
    for (const n of names) {
      folder = this.free(folder + n, "", true)
      this.folders.add(lower(folder))
      folder += "/"
    }
    const dot = name.includes(".") ? name.lastIndexOf(".") : name.length
    const target = this.free(folder + name.slice(0, dot), name.slice(dot), false)
    this.used.add(lower(target))
    this.targets.set(key(source), target)
    const link = lower(stem(fileName(target)))
    this.names.set(link, (this.names.get(link) ?? 0) + 1)
  }

  private free(name: string, end: string, isFolder: boolean): string {
    const isTaken = (path: string) => this.has(path) || (!isFolder && this.folders.has(lower(path)))
    if (!isTaken(name + end)) return name + end
    const place = lower(`${name}/${isFolder ? "/" : end}`)
    let i = this.numbers.get(place) ?? 2
    while (isTaken(`${name} (${i})${end}`)) i++
    this.numbers.set(place, i)
    return `${name} (${i})${end}`
  }

  /** Both paths of the export lead to the same file. */
  alias(source: string, to: string): void {
    this.targets.set(key(source), this.find(to)!)
  }

  /** Relative to the folder of the import. */
  find(source: string): string | undefined {
    return this.targets.get(key(source))
  }

  path(source: string): string {
    return join2(this.into, this.find(source)!)
  }

  /** The name alone leads to the file only if no other one has it. */
  link(target: string): string {
    const name = stem(fileName(target))
    return this.names.get(lower(name)) === 1 ? name : stem(join2(this.into, target))
  }
}

export function wikilink(target: string, label = "", embed = false): string {
  const alias = label.replace(/\[/g, "(").replace(/\]/g, ")").trim()
  return `${embed ? "!" : ""}[[${target}${alias && alias !== target ? `|${alias}` : ""}]]`
}
