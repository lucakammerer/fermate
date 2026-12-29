import { type Files, wikilink } from "@fermate/core"

const stem = (path: string) => path.replace(/\.md$/i, "")
const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1)

/** YAML with values that are written already. A key that comes twice would make all of it unreadable. */
export function frontmatter(props: [string, string][]): string {
  const names = new Set<string>()
  const lines = props.map(([name, value]) => {
    let key = name
    for (let i = 2; names.has(key); i++) key = `${name} (${i})`
    names.add(key)
    return `${/^[\p{L}\p{N}][\p{L}\p{N}_()/.-]*$/u.test(key) ? key : JSON.stringify(key)}: ${value}`
  })
  return lines.length ? `---\n${lines.join("\n")}\n---\n` : ""
}

/** Hides code from `fn`, a block behind \uE000 and inline code behind \uE001, each up to \uE002. */
export function outsideCode(text: string, fn: (text: string) => string): string {
  const blocks: string[] = []
  const inline: string[] = []
  const hide = (mark: string, code: string[]) => (m: string) => `${mark}${code.push(m) - 1}\uE002`
  const hidden = text
    .replace(/(?<=^[ \t]*(?:[-*+>][ \t]+)*)(`{3,}(?=[^`\n]*\n)|~{3,}(?!~))[^\n]*\n(?:(?![ \t]*\1)[^\n]*\n)*(?:[ \t]*\1[`~]*|[^\n]*$(?![\s\S]))/gm, hide("\uE000", blocks))
    .replace(/(?<!`)(`+)(?!`)[^\n]*?[^`\n]\1(?!`)/g, hide("\uE001", inline))
  // Without code behind it, the mark is a letter of the text.
  const show = (s: string, marks: RegExp, code: string[]) => s.replace(marks, (m, i: string) => code[Number(i)] ?? m)
  // Inline code can have a block in it.
  return show(show(fn(hidden), /\uE001(\d+)\uE002/g, inline), /\uE000(\d+)\uE002/g, blocks)
}

const LINK = /(!?)\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\]\(((?=[^)\s])[^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/g

/** Turns relative links into wikilinks. Links to files that are not in the export stay. */
export function relink(path: string, text: string, files: Files): string {
  const dir = path.split("/").slice(0, -1)
  const convert = (s: string, table: boolean): string =>
    s.replace(LINK, (_m, bang: string, label: string, href: string) => {
      const source = [...dir]
      let decoded = href.replace(/#.*$/, "")
      try {
        decoded = decodeURIComponent(decoded)
      } catch {
        // A name with a plain % is not encoded.
      }
      for (const p of decoded.split("/")) {
        if (p === "..") source.pop()
        else if (p !== ".") source.push(p)
      }
      const target = decoded && files.find(source.join("/"))
      if (!target) return `${bang}[${label.includes("](") ? convert(label, table) : label}](${href})`
      const link = files.link(target)
      if (table && !bang && label && label !== link && /\.md$/i.test(target)) return `[${label}](${encodeURI(files.path(source.join("/"))).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29"))})`
      const name = fileName(decoded)
      // A wikilink cannot hold the image in it.
      if (label.includes("](")) return `${convert(label, table)} ${wikilink(link)}`
      const same = label === name || stem(label) === stem(name) || label === name.replace(/\.[^.]*$/, "")
      return wikilink(link, table || same ? "" : label, !!bang)
    })
  return text
    .split("\n")
    .map((l) => (l.includes("](") ? convert(l, /^\s*\|/.test(l)) : l))
    .join("\n")
}
