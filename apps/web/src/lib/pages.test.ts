import { expect, test } from "vitest"
import { Pages } from "./pages"

test("a page knows which others are open", async () => {
  const channels = [1, 2, 3].map(() => new BroadcastChannel("pages.test"))
  const pages = channels.map((c) => new Pages(c))
  channels[2].close()
  const open = await pages[0].open()
  expect(pages.map((p) => open.has(p.id))).toEqual([false, true, false])
  channels.forEach((c) => c.close())
})
