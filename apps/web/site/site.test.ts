import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vitest"
import { planUntil } from "./plan"

const root = join(import.meta.dirname, "../../..")
const page = readFileSync(join(import.meta.dirname, "index.html"), "utf8")
/** The text of an element as the browser shows it. */
const shown = (start: RegExp) => /^([\s\S]*?)<\/pre>/.exec(page.slice(start.exec(page)!.index).replace(/^<[^>]+>/, ""))![1].replace(/<[^>]+>/g, "").replaceAll("&gt;", ">")

it("shows lines that are in the sample data", () => {
  expect(readFileSync(join(root, "demo/Lineare Algebra/Eigenwerte.md"), "utf8")).toContain(shown(/<pre id="excerpt">/))
})

it("has the same install command as the README", () => {
  const command = shown(/<pre tabindex="0">/)
  expect(command).toMatch(/^docker run /)
  expect(readFileSync(join(root, "README.md"), "utf8")).toContain(`\n${command}\n`)
})

it.each([10, 28, 42])("plans every card before an exam in %i days and all of them again on the last day", (days) => {
  const { counts, learned, perDay } = planUntil(days, new Date(2026, 11, 28))
  expect([counts.length, learned, counts.at(-1)]).toEqual([days, 300, 300])
  expect(Math.max(...counts.slice(0, -1))).toBeLessThan(150)
  expect(perDay).toBe(days === 10 ? 38 : 20)
})
