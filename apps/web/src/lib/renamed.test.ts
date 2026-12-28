import { expect, it } from "vitest"

it("keeps text that was not saved when Fermate was called Gyrus", async () => {
  const kept: Record<string, string> = { "gyrus.draft.a": "typed", "gyrus.theme": "dark", "fermate.theme": "light", other: "x" }
  const store = Object.defineProperties(kept, {
    getItem: { value: (key: string) => kept[key] ?? null },
    setItem: { value: (key: string, value: string) => void (kept[key] = value) },
    removeItem: { value: (key: string) => void delete kept[key] },
  }) as unknown as Storage
  const { takeOver } = await import("./renamed")
  takeOver(store)
  expect({ ...kept }).toEqual({ "fermate.draft.a": "typed", "fermate.theme": "light", other: "x" })
})
