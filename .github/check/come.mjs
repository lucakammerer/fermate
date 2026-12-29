import { PDF, check, existsSync, join, note, rmSync, run, setUp, shown, sleep, type, until, writeFileSync } from "./lib.mjs"

const gone = (tab, pane) => tab.locator(pane, { hasText: "This note does not exist" }).count()
const SIDE = "[data-pane=side]"

await run({
  /** A folder sync or a change of the branch takes two open notes away and brings them back. */
  async "two notes go and come back"(web) {
    for (const both of [false, true])
      for (const delay of [200, 500, 600, 700, 800, 900, 1000, 1100, 1300, 2500]) {
        const it = await setUp(web)
        it.put("A.md", "- first\n")
        it.put("B.md", "- second\n")
        await sleep(400)
        const tab = await it.open("A.md", both ? "B.md" : undefined)
        rmSync(join(it.vault, "A.md"))
        if (both) rmSync(join(it.vault, "B.md"))
        await sleep(delay)
        it.put("A.md", "- first again\n")
        if (both) it.put("B.md", "- second again\n")
        const a = await until(async () => (await shown(tab)) === "first again")
        const b = !both || (await until(async () => (await shown(tab, SIDE)) === "second again"))
        check(a && b, `${both ? "two notes beside each other" : "one note"}, back after ${delay} ms: ${a ? "main shown" : `main NOT shown (says missing: ${await gone(tab, "main")})`}${both ? (b ? ", side shown" : `, side NOT shown (says missing: ${await gone(tab, SIDE)})`) : ""}`)
        await it.end()
      }
  },
  /** The file comes back after the last look at the disk was answered by the server, and the answer is slower than the event. */
  async "a file comes back while the page hears that it is gone"(web) {
    const it = await setUp(web, { files: { "A.md": "- first\n" } })
    const tab = await it.open("A.md")
    let n = 0
    await tab.route(({ pathname, searchParams }) => pathname === "/api/file" && searchParams.get("path") === "A.md", async (route) => {
      if (++n !== 2) return route.continue()
      const response = await route.fetch()
      note("second answer", response.status())
      const before = await tab.evaluate(() => window.__events.length)
      it.put("A.md", "- first again\n")
      await tab.waitForFunction((b) => window.__events.length > b, before)
      await sleep(50)
      await route.fulfill({ response })
    })
    rmSync(join(it.vault, "A.md"))
    check(await until(async () => (await shown(tab)) === "first again"), "a note is shown whose file comes back while the last look at it is under way")
    await it.end()
  },
  async "a note changes while it is loaded"(web) {
    const it = await setUp(web, { files: { "A.md": "- old\n" } })
    const tab = await it.open("Other.md")
    await tab.route(({ pathname, searchParams }) => pathname === "/api/file" && searchParams.get("path") === "A.md", async (route) => {
      const response = await route.fetch()
      await sleep(400)
      const before = await tab.evaluate(() => window.__events.length)
      it.put("A.md", "- old\n- new\n")
      await tab.waitForFunction((b) => window.__events.length > b, before)
      await sleep(50)
      await route.fulfill({ response })
    }, { times: 1 })
    await tab.locator('aside.side a[title="A.md"]').click()
    await tab.locator("main .cm-line", { hasText: "old" }).waitFor()
    check(await until(async () => (await shown(tab)) === "old\nnew", 4000), `a note that changes while it is loaded shows the change (shown: ${JSON.stringify(await shown(tab))})`)
    await type(tab, "- mine")
    await sleep(2500)
    check(/- new/.test(it.read("A.md")), `and typing does not take it away on the disk (disk ${JSON.stringify(it.read("A.md"))}, conflict shown ${await tab.locator("text=This note changed on disk").count()})`)
    await it.end()
  },
  async "a file that comes in parts"(web) {
    for (const lag of [20, 300]) {
      const it = await setUp(web)
      it.net.lag = lag
      const tab = await it.open("Late.md", "Late.pdf")
      await tab.locator("main", { hasText: "This note does not exist" }).waitFor()
      await tab.locator(SIDE, { hasText: "This PDF cannot be opened" }).waitFor()
      writeFileSync(join(it.vault, "Late.md"), "")
      writeFileSync(join(it.vault, "Late.pdf"), PDF.subarray(0, 2000))
      await sleep(250)
      writeFileSync(join(it.vault, "Late.md"), "- a\n")
      await sleep(250)
      writeFileSync(join(it.vault, "Late.md"), "- a\n- b\n")
      writeFileSync(join(it.vault, "Late.pdf"), PDF)
      check(await until(async () => (await shown(tab)) === "a\nb"), `a note that comes in parts is shown whole, lag ${lag} (${JSON.stringify(await shown(tab))})`)
      check(await until(async () => (await tab.locator(`${SIDE} .textLayer`).count()) > 0), `a PDF that comes in parts is shown, lag ${lag}`)
      await it.end()
    }
  },
  async "without a connection"(web) {
    const it = await setUp(web, { files: { "A.md": "- first\n" } })
    let tab = await it.open("A.md")
    it.down()
    rmSync(join(it.vault, "A.md"))
    await sleep(1000)
    await it.up()
    check(await until(async () => (await gone(tab, "main")) > 0, 15000), "a note that was deleted without a connection says so afterwards")
    it.down()
    it.put("A.md", "- back\n")
    await sleep(1000)
    await it.up()
    check(await until(async () => (await shown(tab)) === "back", 15000), "and is shown when it came back without a connection")
    await type(tab, "- mine")
    check(await until(async () => it.read("A.md") === "- back\n- mine"), "and what is typed then is saved")
    await tab.close()

    tab = await it.open("Other.md")
    it.down()
    await tab.locator('aside.side a[title="A.md"]').click()
    await tab.locator("main", { hasText: "No connection" }).waitFor()
    await it.up()
    check(await until(async () => (await shown(tab)) === "back\nmine", 15000), "a note that was opened without a connection is shown when it is back")
    await it.end()
  },
  async "typed text and a file that goes and comes"(web) {
    const it = await setUp(web, { files: { "A.md": "- first\n", "C.md": "- c\n" } })
    let tab = await it.open("A.md")
    await tab.route("**/api/file", (r) => (r.request().method() === "PUT" ? r.abort() : r.continue()))
    await type(tab, "- mine")
    rmSync(join(it.vault, "A.md"))
    await tab.locator("text=This note was deleted while").waitFor()
    it.put("A.md", "- first\n- theirs\n")
    check(await until(async () => (await tab.locator("text=This note changed on disk").count()) > 0), "what was typed is offered when the deleted note comes back with other text")
    await tab.unroute("**/api/file")
    await sleep(6000)
    check((await shown(tab)) === "first\nmine" && it.read("A.md") === "- first\n- theirs\n", `and nothing is overwritten on either side (${JSON.stringify(await shown(tab))})`)
    await tab.close()

    // Typing goes on while the file is replaced again and again.
    tab = await it.open("C.md")
    await tab.locator("main .cm-content").click()
    await tab.keyboard.press("ControlOrMeta+End")
    let typed = ""
    for (let i = 0; i < 12; i++) {
      await tab.keyboard.type(`x${i} `, { delay: 40 })
      typed += `x${i} `
      if (i % 3 === 0 && existsSync(join(it.vault, "C.md"))) rmSync(join(it.vault, "C.md"))
      if (i % 3 === 2) it.put("C.md", "- c\n")
    }
    await sleep(3000)
    const now = await shown(tab)
    check(now.replace(/\s/g, "").includes(typed.replace(/\s/g, "")), `nothing that was typed is gone while the file goes and comes (${JSON.stringify(now)}, disk ${existsSync(join(it.vault, "C.md")) ? JSON.stringify(it.read("C.md")) : "none"})`)
    await it.end()
  },
})
