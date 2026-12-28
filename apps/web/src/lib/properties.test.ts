import { expect, it } from "vitest"
import { propertiesOf, withProperties } from "./properties"

it("changes one property and leaves the others and the text alone", () => {
  const note = "---\n# mine\ntitle: A\naliases:\n  - LA\n  - Lineare Algebra\nexam: 2027-01-18\n---\n# A\n\n---\ntags: no\n---\n"
  const changed = withProperties(note, { aliases: ["LA", "Weber: A, B"], tags: ["ws26"] })
  expect(changed).toBe('---\n# mine\ntitle: A\naliases: [LA, "Weber: A, B"]\nexam: 2027-01-18\ntags: [ws26]\n---\n# A\n\n---\ntags: no\n---\n')
  expect(propertiesOf(changed!)).toMatchObject({ aliases: ["LA", "Weber: A, B"], tags: ["ws26"] })
})

it("makes the block above a note and takes it away again", () => {
  const made = withProperties("# A\n", { aliases: ["B"], new_per_day: 30 })
  expect(made).toBe("---\naliases: [B]\nnew_per_day: 30\n---\n# A\n")
  expect(withProperties(made!, { aliases: [], new_per_day: undefined })).toBe("# A\n")
})

it.each([
  ["a list over several lines", "exam: 2027-01-18\ntags: [\n  a,\n  b\n]"],
  ["a list with an empty line", "exam: 2027-01-18\ntags:\n  - a\n\n  - b"],
  ["a list with a comment", "exam: 2027-01-18\ntags:\n  - a\n# c\n  - b"],
  ["a space before the colon", "exam: 2027-01-18\ntags : [a, b]"],
  ["a name in quotes", 'exam: 2027-01-18\n"tags": [a, b]'],
  ["an indented block", "  exam: 2027-01-18\n  tags: [a, b]"],
  ["a block in braces", "{exam: 2027-01-18, tags: [a, b]}"],
  ["a block that cannot be read", "title: Foo: Bar\ntags: [a, b]"],
])("changes nothing or everything that was asked for: %s", (_, block) => {
  const note = `---\n${block}\n---\n# A\n`
  const before = propertiesOf(note)
  const changed = withProperties(note, { tags: ["a", "c"] })
  if (changed !== null) expect(propertiesOf(changed)).toEqual({ ...before, tags: ["a", "c"] })
  if (!Object.keys(before).length) expect(changed).toBeNull()
})
