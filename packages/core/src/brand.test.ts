import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vitest"
import brand from "../../../brand.json"

const root = join(import.meta.dirname, "../../..")
/** What users of the app can get to see. The rest of the repository keeps its own name. */
const visible = /^(apps|packages|plugins|crates)\/[^/]+\/(src|public|index\.html|styles\.css|build\.mjs|vite\.config\.ts|manifest\.json)/
/** In Anki the deck and the model keep their name, as cards that are already there belong to them. */
const anki = /^(packages|crates)\/anki\/|"root deck name"/

it("writes the name of the app only in brand.json", () => {
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root, encoding: "utf8" }).split("\n")
  const sources = files.filter((f) => visible.test(f) && !f.endsWith(".test.ts") && existsSync(join(root, f)))
  expect(sources.length).toBeGreaterThan(60)
  const name = new RegExp(`\\b(Fermate|${brand.name})\\b`)
  const found = sources.flatMap((f) =>
    readFileSync(join(root, f), "utf8")
      .split("\n")
      .map((line, i) => `${f}:${i + 1}: ${line.trim()}`)
      .filter((line) => name.test(line.replace(/: (\/\/|\/?\*).*/, "")) && !anki.test(line)),
  )
  expect(found).toEqual([])
})
