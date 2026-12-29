import { cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"
import { addDemoHistory } from "./demo"
import { Vault } from "./vault"

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fermate-demo-"))
  cpSync(join(import.meta.dirname, "../../../../demo"), dir, { recursive: true, filter: (path) => !path.includes(".fermate") })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const COURSES = { de: ["Lineare Algebra", "Rechnerarchitektur"], en: ["Computer Architecture", "Linear Algebra"] }

it.each([
  ["de", "2026-12-28T00:05:00"],
  ["de", "2027-03-28T13:00:00"],
  ["en", "2026-12-28T00:05:00"],
  ["en", "2027-03-28T13:00:00"],
] as const)("has something to study and something behind it, in %s on %s", async (lang, day) => {
  const now = new Date(day)
  const vault = await Vault.open(join(dir, lang))
  await addDemoHistory(vault, now)
  expect(vault.reviewEntries().length).toBeGreaterThan(100)
  expect(vault.reviewEntries().filter((r) => new Date(r.ts) >= now)).toEqual([])
  const { courses, due } = vault.stats(undefined, now)
  expect(courses.map((c) => [c.title, c.daysLeft])).toEqual([[COURSES[lang][0], 21], [COURSES[lang][1], 49]])
  expect(due).toBeGreaterThan(3)
  expect(due).toBeLessThan(25)
  await vault.close()
})

it("links only to notes and files that are there, and has the same cards in both languages", async () => {
  const cards = []
  for (const lang of ["de", "en"]) {
    const vault = await Vault.open(join(dir, lang))
    const notes = vault.files().filter((f) => f.kind === "note")
    const links = notes.flatMap(({ path }) => [...vault.read(path).content.matchAll(/\[\[([^\]#]+)/g)].map((m) => m[1]))
    expect(links.length).toBeGreaterThan(10)
    expect(links.filter((target) => !vault.resolve(target))).toEqual([])
    cards.push(notes.map(({ path }) => vault.cards().filter((c) => c.path === path).map((c) => c.kind).join()).sort())
    await vault.close()
  }
  expect(cards[1]).toEqual(cards[0])
})
