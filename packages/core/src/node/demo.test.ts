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

it.each(["2026-12-28T00:05:00", "2027-03-28T13:00:00"])("has something to study and something behind it on %s", async (day) => {
  const now = new Date(day)
  const vault = await Vault.open(dir)
  await addDemoHistory(vault, now)
  expect(vault.reviewEntries().length).toBeGreaterThan(100)
  expect(vault.reviewEntries().filter((r) => new Date(r.ts) >= now)).toEqual([])
  const { courses, due } = vault.stats(undefined, now)
  expect(courses.map((c) => [c.title, c.daysLeft])).toEqual([["Lineare Algebra", 21], ["Rechnerarchitektur", 49]])
  expect(due).toBeGreaterThan(3)
  expect(due).toBeLessThan(25)
  await vault.close()
})

it("links only to notes and files that are there", async () => {
  const vault = await Vault.open(dir)
  const links = vault.files().flatMap(({ path }) => (path.endsWith(".md") ? [...vault.read(path).content.matchAll(/\[\[([^\]#]+)/g)].map((m) => m[1]) : []))
  expect(links.length).toBeGreaterThan(10)
  expect(links.filter((target) => !vault.resolve(target))).toEqual([])
  await vault.close()
})
