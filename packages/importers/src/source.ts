import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import type { ImportPlan } from "@fermate/core/node"
import { unzipSync } from "fflate"

export interface Source extends Map<string, Uint8Array> {
  /** Files that could not be read, with the reason. */
  skipped?: string[]
}

const NOTION_ID = /\s[0-9a-f]{32}(?=$|\.|_all\.csv$)/i
const CP850 = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑ"

/** A page called ".NET" is a note, `.obsidian` is not. */
const isHidden = (path: string) =>
  path.split("/").some((seg, i, all) => /^(\._.*|\.\.?|__MACOSX|node_modules)$/.test(seg) || (seg.startsWith(".") && !NOTION_ID.test(seg) && !(i === all.length - 1 && isNote(seg))))

export function readSource(path: string): Source {
  const out: Source = new Map()
  const skipped: string[] = (out.skipped = [])
  if (statSync(path).isFile()) {
    const data = new Uint8Array(readFileSync(path))
    if (!/\.zip$/i.test(path)) {
      out.set(path.split(/[\\/]/).pop()!, data)
      return out
    }
    unzip(data, out)
    return unwrap(out)
  }
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name)
      const rel = relative(path, full).split(sep).join("/")
      if (e.isDirectory()) {
        if (!isHidden(`${rel}/x`)) walk(full)
      } else if (isHidden(rel)) continue
      else if (e.isSymbolicLink()) skipped.push(`${rel}, a link to another place`)
      else if (e.isFile()) put(out, rel, new Uint8Array(readFileSync(full)))
    }
  }
  walk(path)
  return out
}

/** Notion splits an export into zips inside of the zip. Those have no other parts. */
function put(out: Source, name: string, data: Uint8Array, isPart = false): void {
  if (!isPart && /-Part-\d+\.zip$/i.test(name)) unzip(data, out, true)
  else out.set(name, data)
}

function unzip(data: Uint8Array, out: Source, isPart = false): void {
  const zip = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  const marked = new Set<string>()
  let at: number | undefined
  // Asks for each file in the order of the directory.
  const filter = ({ name }: { name: string }) => {
    at ??= directory(zip)
    if (zip.readUInt16LE(at + 8) & 0x800) marked.add(name)
    at += 46 + zip.readUInt16LE(at + 28) + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
    return true
  }
  for (const [raw, content] of Object.entries(unzipSync(data, { filter }))) {
    const name = (marked.has(raw) ? raw : zipName(raw)).replace(/\\/g, "/")
    if (name.split("/").includes("..")) out.skipped?.push(`${name}, which leads out of the export`)
    else if (!name.endsWith("/") && !isHidden(name)) put(out, name, content, isPart)
  }
}

/** Where the list of the files of a zip starts. */
function directory(zip: Buffer): number {
  const end = zip.lastIndexOf("PK\x05\x06", zip.length - 22)
  const large = end >= 20 && zip.readUInt32LE(end - 20) === 0x07064b50 ? zip.readUInt32LE(end - 12) : undefined
  return large !== undefined && zip.readUInt32LE(large) === 0x06064b50 ? zip.readUInt32LE(large + 48) : zip.readUInt32LE(end + 16)
}

/** The Finder writes names as UTF-8 and Windows as code page 850, both without the mark for UTF-8, and fflate reads them as Latin-1. */
function zipName(name: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(name, (c) => c.charCodeAt(0)))
  } catch {
    return name.replace(/[\u0080-\u00a5]/g, (c) => CP850[c.charCodeAt(0) - 0x80] ?? c).replace(/\u00e1/g, "ß")
  }
}

function unwrap(src: Source): Source {
  const tops = new Set([...src.keys()].map((k) => k.split("/")[0]))
  if (tops.size !== 1 || tops.has("pages") || tops.has("journals") || [...src.keys()].some((k) => !k.includes("/"))) return src
  const prefix = `${[...tops][0]}/`
  return Object.assign(new Map([...src].map(([k, v]) => [k.slice(prefix.length), v])), { skipped: src.skipped })
}

/** Undefined if the file is not Unicode. It is then copied as it is, because a guess could change its umlauts. */
export function text(path: string, b: Uint8Array, plan: ImportPlan): string | undefined {
  try {
    const encoding = b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : "utf-8"
    return new TextDecoder(encoding, { fatal: true }).decode(b)
  } catch {
    plan.warnings.push(`${path} is not UTF-8 and is copied without changes. Save it as UTF-8 and import it again.`)
    return undefined
  }
}

export const isNote = (p: string) => /\.(md|markdown)$/i.test(p)
