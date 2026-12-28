const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " }

export function toAnkiHtml(md: string): string {
  return md
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, t: string) => `\\[${t.trim()}\\]`)
    .replace(/\$(?=\S)((?:\\\$|[^$\n])*?\S|\S)\$/g, (_m, t: string) => `\\(${t}\\)`)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\r?\n/g, "<br>")
}

export function fromAnkiHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>|<\/div>|<\/p>/gi, "\n")
    .replace(/<(b|strong)>([\s\S]*?)<\/\1>/gi, "**$2**")
    .replace(/<code>([\s\S]*?)<\/code>/gi, "`$1`")
    .replace(/<img[^>]*src="([^"]+)"[^>]*>/gi, "![[$1]]")
    .replace(/<[^>]+>/g, "")
    .replace(/\\\[([\s\S]+?)\\\]/g, (_m, t: string) => `$$${t}$$`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_m, t: string) => `$${t}$`)
    .replace(/&(#?\w+);/g, (m, e: string) => ENT[e] ?? (e.startsWith("#") ? String.fromCodePoint(Number(e.slice(1))) : m))
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export const clozeToMarkdown = (s: string) => s.replace(/\{\{c(\d+)::([\s\S]*?)(?:::[^}]*)?\}\}/g, "{{c$1::$2}}")
