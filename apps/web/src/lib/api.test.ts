import { afterEach, expect, test, vi } from "vitest"
import { api, askAhead } from "./api"

afterEach(() => vi.unstubAllGlobals())

test("a save outlives its page unless the browser would refuse it for its size", async () => {
  const sent: RequestInit[] = []
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => (sent.push(init), { ok: true, json: async () => ({ hash: "1" }) }))
  for (const text of ["short", "a".repeat(59_000), "ä".repeat(33_000), "\n".repeat(33_000)]) await api.save("a.md", text, null, { page: "p", n: 1 })
  expect(sent.map((init) => init.keepalive)).toEqual([true, true, false, false])
  for (const { body, keepalive } of sent) expect(new Blob([body as string]).size < 64 * 1024).toBe(keepalive)
})

test("what was asked for ahead while a save was on its way is asked for again after it", async () => {
  let content = "old"
  let arrive = () => {}
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    if (init.method === "PUT") await new Promise<void>((done) => (arrive = done))
    return { ok: true, json: async () => content }
  })
  const save = api.save("a.md", "new", null, { page: "p", n: 1 })
  askAhead("/review?path=a.md")
  await new Promise((done) => setTimeout(done))
  content = "new"
  arrive()
  await save
  expect(await api.due(undefined, "a.md")).toBe("new")
})

test("an answer that breaks off is a failure and not an empty one", async () => {
  vi.stubGlobal("fetch", async () => new Response('[{"path":"a.md"'))
  await expect(api.files()).rejects.toThrow()
})
