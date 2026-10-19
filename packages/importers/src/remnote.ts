import { type ImportPlan, emptyPlan } from "@gyrus/core/node"
import { type Source, isNote, join2, text } from "./source"

const ITEM = /^\s*([-*+]|\d+[.)])\s/

export function remnoteText(input: string): string {
  return input
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => {
      if (!l.trim()) return ""
      const indent = /^\s*/.exec(l)![0].replace(/\t/g, "  ")
      const body = l.trim()
      return ITEM.test(l) ? `${indent}${body}` : `${indent}- ${body}`
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
}

export function remnoteMarkdown(input: string): string {
  return input
    .replace(/\r\n/g, "\n")
    .replace(/#\[\[([^\]]+)\]\]/g, (_m, t: string) => (/\s/.test(t) ? `[[${t}]]` : `#${t}`))
}

interface Rem {
  _id: string
  key?: unknown[]
  value?: unknown[]
  children?: string[]
  parent?: string | null
  n?: number
}

function richText(parts: unknown[] | undefined, byId: Map<string, Rem>): string {
  return (parts ?? [])
    .map((p) => {
      if (typeof p === "string") return p
      const o = p as { i?: string; text?: string; _id?: string; b?: boolean; l?: boolean; q?: boolean; code?: boolean }
      if (o.i === "q" && o._id) return `[[${richText(byId.get(o._id)?.key, byId) || o._id}]]`
      if (o.i === "m") {
        let t = o.text ?? ""
        if (o.code) t = `\`${t}\``
        if (o.b) t = `**${t}**`
        return t
      }
      if (o.i === "x") return `$${o.text ?? ""}$`
      return o.text ?? ""
    })
    .join("")
    .replace(/\n/g, " ")
    .trim()
}

function remnoteJson(json: { docs?: Rem[] }, into: string, plan: ImportPlan): void {
  const rems = json.docs ?? []
  const byId = new Map(rems.map((r) => [r._id, r]))
  const outline = (id: string, depth: number, out: string[]) => {
    const r = byId.get(id)
    if (!r) return
    const front = richText(r.key, byId)
    const back = richText(r.value, byId)
    if (front || back) out.push(`${"  ".repeat(depth)}- ${back ? `${front} >> ${back}` : front}`)
    for (const c of r.children ?? []) outline(c, depth + 1, out)
  }
  for (const r of rems) {
    if (r.parent || !(r.children?.length)) continue
    const title = richText(r.key, byId).replace(/[\\/:*?"<>|]/g, "-").trim()
    if (!title) continue
    const lines = [`# ${title}`, ""]
    for (const c of r.children ?? []) outline(c, 0, lines)
    if (lines.length > 2) plan.files.push({ path: join2(into, `${title}.md`), content: `${lines.join("\n")}\n` })
  }
}

export function importRemnote(src: Source, into = "RemNote"): ImportPlan {
  const plan = emptyPlan()
  for (const [path, data] of src) {
    if (/\.json$/i.test(path)) {
      try {
        remnoteJson(JSON.parse(text(data)), into, plan)
      } catch {
        plan.warnings.push(`Could not read ${path} as a RemNote JSON export`)
      }
    } else if (/\.txt$/i.test(path)) plan.files.push({ path: join2(into, path.replace(/\.txt$/i, ".md")), content: `${remnoteText(text(data)).trimEnd()}\n` })
    else if (isNote(path)) plan.files.push({ path: join2(into, path), content: remnoteMarkdown(text(data)) })
    else plan.files.push({ path: join2(into, path), content: data })
  }
  return plan
}
