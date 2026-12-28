import { afterEach, expect, test, vi } from "vitest"
import { api } from "./api"

afterEach(() => vi.unstubAllGlobals())

test("a save outlives its page unless the browser would refuse it for its size", async () => {
  const sent: RequestInit[] = []
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => (sent.push(init), { ok: true, json: async () => ({ hash: "1" }) }))
  for (const text of ["short", "a".repeat(59_000), "ä".repeat(33_000), "\n".repeat(33_000)]) await api.save("a.md", text, null, { page: "p", n: 1 })
  expect(sent.map((init) => init.keepalive)).toEqual([true, true, false, false])
  for (const { body, keepalive } of sent) expect(new Blob([body as string]).size < 64 * 1024).toBe(keepalive)
})
