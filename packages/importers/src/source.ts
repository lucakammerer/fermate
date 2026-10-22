import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { unzipSync } from "fflate"

export type Source = Map<string, Uint8Array>

const SKIP = /(^|\/)(\.[^/]*|__MACOSX|node_modules)(\/|$)/

export function readSource(path: string): Source {
  const out: Source = new Map()
  if (statSync(path).isFile()) {
    if (!/\.zip$/i.test(path)) {
      out.set(path.split(/[\\/]/).pop()!, new Uint8Array(readFileSync(path)))
      return out
    }
    for (const [name, data] of Object.entries(unzipSync(new Uint8Array(readFileSync(path))))) {
      if (!name.endsWith("/") && !SKIP.test(name)) out.set(name, data)
    }
    return unwrap(out)
  }
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name)
      const rel = relative(path, full).split(sep).join("/")
      if (SKIP.test(rel)) continue
      if (e.isDirectory()) walk(full)
      else if (e.isFile()) out.set(rel, new Uint8Array(readFileSync(full)))
    }
  }
  walk(path)
  return out
}

function unwrap(src: Source): Source {
  const tops = new Set([...src.keys()].map((k) => k.split("/")[0]))
  if (tops.size !== 1 || [...src.keys()].some((k) => !k.includes("/"))) return src
  const prefix = `${[...tops][0]}/`
  return new Map([...src].map(([k, v]) => [k.slice(prefix.length), v]))
}

export const text = (b: Uint8Array) => new TextDecoder().decode(b).replace(/^\uFEFF/, "")
export const isNote = (p: string) => /\.(md|markdown)$/i.test(p)
export const join2 = (...parts: string[]) => parts.filter(Boolean).join("/").replace(/\/+/g, "/")
