import { PDF, check, note, run, setUp, sleep, until } from "./lib.mjs"

const HOST = "main .pdf-text"
const bar = (tab) => tab.locator(".marking").count()
const mark = async (tab) => {
  await tab.locator(HOST).focus()
  await tab.keyboard.press("ArrowDown")
  await tab.locator(".marking").waitFor()
  await tab.keyboard.press("Enter")
  await tab.waitForFunction(() => !!document.activeElement?.closest(".marking"))
}
const scroll = (tab, by) => tab.locator("main.view").evaluate((el, by) => void (el.scrollTop += by), by)

await run({
  async "the buttons for marked text"(web) {
    const it = await setUp(web, { files: { "P.pdf": PDF, "N.md": "- n\n" } })
    const tab = await it.open("P.pdf", "N.md")
    await tab.locator("main .textLayer span").first().waitFor()
    const goes = (what, ms = 1500) => until(async () => !(await bar(tab)), ms).then((ok) => check(ok, `the buttons go away ${what}`))
    const ways = {
      "with a click into the text of the PDF": () => tab.locator(HOST).click({ position: { x: 5, y: 300 } }),
      "with a click into the note beside it": () => tab.locator("[data-pane=side] .cm-content").click(),
      "with a click into the sidebar": () => tab.locator("aside.side").click({ position: { x: 5, y: 400 } }),
      "with a click into the bar above": () => tab.locator("header.topbar").click({ position: { x: 300, y: 8 } }),
      "with Escape": () => tab.keyboard.press("Escape"),
      "with Tab to the end and a scroll": async () => {
        for (let i = 0; i < 2; i++) await tab.keyboard.press("Tab")
        note("focus is in", await tab.evaluate(() => document.activeElement.outerHTML.slice(0, 80)))
        await tab.evaluate(() => window.getSelection().removeAllRanges())
        await scroll(tab, 40)
      },
    }
    for (const [what, how] of Object.entries(ways)) {
      await mark(tab)
      await how()
      if (!(await goes(what))) {
        await tab.keyboard.press("Escape")
        await tab.reload()
        await tab.locator("main .textLayer span").first().waitFor()
      }
    }
    await mark(tab)
    await scroll(tab, 30)
    await sleep(300)
    check((await bar(tab)) === 1, "and stay while the page scrolls a little")
    await tab.keyboard.press("Enter")
    check(await until(async () => /P\.pdf/.test(it.read("N.md"))), `Enter keeps the text (${JSON.stringify(it.read("N.md"))})`)
    await goes("after that")
    const was = it.read("N.md")
    await scroll(tab, -30)
    await sleep(500)
    check((await bar(tab)) === 0 && it.read("N.md") === was, "and do not come back with the next scroll")
    // Twice, as a key that bounces.
    await mark(tab)
    await tab.evaluate(() => {
      const b = document.activeElement
      b.click()
      b.click()
    })
    await sleep(1500)
    note(`two clicks at once: ${it.read("N.md").split("\n").filter((l) => /\.pdf/.test(l)).length} lines in the note, 1 was there`)
    // With the mouse.
    const line = tab.locator("main .textLayer span").nth(3)
    const r = await line.boundingBox()
    await tab.mouse.move(r.x - 1, r.y + r.height / 2)
    await tab.mouse.down()
    await tab.mouse.move(r.x + r.width + 1, r.y + r.height / 2, { steps: 5 })
    await tab.mouse.up()
    await tab.locator(".marking").waitFor()
    await tab.locator("[data-pane=side] .cm-content").click()
    await goes("after marking with the mouse and a click beside it")
    check(!it.errors.length, `no errors of the page ${it.errors.join(" | ").slice(0, 600)}`)
    await it.end()
  },
  async "a PDF that is open stays where it is"(web) {
    const it = await setUp(web, { files: { "P.pdf": PDF } })
    const tab = await it.open("P.pdf")
    await tab.locator("main .textLayer span").first().waitFor()
    await scroll(tab, 200)
    await tab.locator("main .pdf-page").first().evaluate((el) => (el.dataset.mine = "1"))
    const asked = it.net.requests.length
    it.put("P.pdf", PDF)
    await sleep(1000)
    it.down()
    await sleep(500)
    await it.up()
    await tab.waitForFunction(() => window.__open > 1, null, { timeout: 20_000 })
    await sleep(1500)
    check((await tab.locator('main .pdf-page[data-mine="1"]').count()) === 1 && (await tab.locator("main.view").evaluate((el) => el.scrollTop)) === 200, `a PDF is not loaded again by events (${it.net.requests.slice(asked).filter(({ line }) => line.includes("/api/raw")).length} requests for it)`)
    await it.end()
  },
})
