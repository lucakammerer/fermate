// The event of a save tells what is in the index, also if another program was quicker.
import { readFileSync, writeFileSync } from "node:fs"
const file = "packages/core/src/node/vault.ts"
let s = readFileSync(file, "utf8")
const at = s.indexOf("  write(rel: string, content: string, baseHash")
const end = s.indexOf("  /** `find` looks for", at)
const old = s.slice(at, end)
const now = old
  .replace("      this.reindexAll(() => {", "      const [now] = this.reindexAll(() => {")
  .replace('{ type: "file", path: rel, hash }', '{ type: "file", path: rel, hash: now.hash, deleted: now.deleted }')
if (now.split("now").length !== old.split("now").length + 3) throw new Error("not patched")
writeFileSync(file, s.slice(0, at) + now + s.slice(end))
