import { PDF, check, join, note, rmSync, run, setUp, shown, sleep, until, writeFileSync } from "./lib.mjs"

await run({
  /** The tests wait now until a page is connected. People do not. */
  async "words typed the moment the note is there"(web) {
    for (const lag of [20, 150, 500])
      for (const leave of ["stays", "closes", "reloads"]) {
        const it = await setUp(web)
        it.net.lag = lag
        let late = 0
        const lost = []
        for (let i = 0; i < 8; i++) {
          const path = `N${i}.md`
          it.put(path, "- a\n")
          await sleep(300)
          let tab = await it.tabOf()
          await tab.goto(it.url(path), { waitUntil: "commit" })
          await tab.locator("main .cm-content").click()
          await tab.keyboard.press("ControlOrMeta+End")
          await tab.keyboard.type("- my words", { delay: i * 25 })
          if (leave === "closes") await Promise.all([tab.waitForEvent("close"), tab.close({ runBeforeUnload: true })])
          if (leave === "reloads") await tab.reload()
          const want = "- a\n- my words"
          if (!(await until(async () => it.read(path) === want, 4000))) {
            late++
            if (tab.isClosed()) tab = await it.open("Other.md")
            if (!(await until(async () => it.read(path) === want, 8000))) lost.push(`${path}: ${JSON.stringify(it.read(path))}`)
          }
          if (!tab.isClosed()) await tab.close()
        }
        check(!lost.length, `words typed at once, page ${leave}, lag ${lag}: ${lost.length} of 8 lost, ${late} only with the next visit ${lost.join("; ")}`)
        await it.end()
      }
  },
  async "another program writes while a page starts"(web) {
    const it = await setUp(web)
    it.net.lag = 150
    const wrong = []
    for (let i = 0; i < 12; i++) {
      const path = `P${i}.md`
      it.put(path, "- a\n")
      await sleep(300)
      const tab = await it.tabOf()
      const going = tab.goto(it.url(path), { waitUntil: "commit" })
      await sleep(i * 60)
      it.put(path, "- a\n- theirs\n")
      await going
      await tab.locator("main .cm-line").first().waitFor()
      if (!(await until(async () => (await shown(tab)) === "a\ntheirs", 4000))) wrong.push(`written after ${i * 60} ms: ${JSON.stringify(await shown(tab))}`)
      await tab.close()
    }
    check(!wrong.length, `a page shows what is written while it starts ${wrong.join("; ")}`)
    await it.end()
  },
  async "no loops"(web) {
    const it = await setUp(web, { files: { "Good.md": "- a\n", "Broken.pdf": "%PDF-1.4 nothing" } })
    const count = (from, what) => it.net.requests.slice(from).filter(({ line }) => line.includes(what)).length
    for (const [path, what] of [["None.md", "/api/file?"], ["None.pdf", "/api/raw?"], ["Broken.pdf", "/api/raw?"], ["Good.md", "/api/file?"]]) {
      const from = it.net.requests.length
      const tab = await it.tabOf()
      let pages = 0
      tab.on("framenavigated", () => pages++)
      await tab.goto(it.url(path))
      await sleep(6000)
      const quiet = it.net.requests.length
      await sleep(4000)
      const all = it.net.requests.slice(from).filter(({ line }) => line.includes("/api/")).length
      check(count(from, what) <= 6 && it.net.requests.length === quiet && pages <= 2, `${path}: ${count(from, what)} requests for the file, ${all} for the API, ${it.net.requests.length - quiet} after 6 s, ${pages} navigations`)
      // Events of other files, and of this one.
      const before = it.net.requests.length
      for (let i = 0; i < 5; i++) {
        it.put("Noise.md", `- ${i}\n`)
        await sleep(300)
      }
      await sleep(1000)
      note(`${path}: after 5 changes of another note ${count(before, what)} requests for the file`)
      await tab.close()
    }
    it.net.eventsFor = 400
    for (const path of ["None.md", "None.pdf"]) {
      const from = it.net.requests.length
      const tab = await it.tabOf()
      await tab.goto(it.url(path))
      await sleep(12000)
      const opened = await tab.evaluate(() => window.__open)
      const asked = count(from, path.endsWith("md") ? "/api/file?" : "/api/raw?")
      check(asked <= 2 * opened + 2, `${path}: a connection that breaks again and again opened ${opened} times and led to ${asked} requests for the file`)
      await tab.close()
    }
    check(!it.errors.length, `no errors of the page ${it.errors.join(" | ").slice(0, 600)}`)
    await it.end()
  },
  async "how fast a note opens"(web) {
    const files = {}
    for (let i = 0; i < 2000; i++) files[`Folder ${i % 40}/Note ${i}.md`] = `# Note ${i}\n\n- a >> b ${i}\n- [[Note ${(i * 7) % 2000}]]\n`
    files["Big.md"] = `# Big\n\n${Array.from({ length: 6000 }, (_, i) => `- line ${i} with some **bold** words and a [[Note ${i % 2000}]]\n`).join("")}`
    const it = await setUp(web, { files })
    await sleep(3000)
    for (const path of ["Other.md", "Big.md"]) {
      const times = []
      let asked = 0
      for (let i = 0; i < 9; i++) {
        const from = it.net.requests.length
        const tab = await it.tabOf()
        const start = Date.now()
        await tab.goto(it.url(path), { waitUntil: "commit" })
        await tab.locator("main .cm-line").first().waitFor()
        times.push(Date.now() - start)
        await sleep(1500)
        asked = it.net.requests.slice(from).filter(({ line }) => line.includes("/api/")).length
        await tab.close()
      }
      times.sort((a, b) => a - b)
      note(`${path}: shown after ${times[4]} ms (${times.join(" ")}), ${asked} requests to the API`)
    }
    await it.end()
  },
  async "two windows"(web) {
    const it = await setUp(web, { files: { "A.md": "- a\n" } })
    const one = await it.open("A.md")
    const two = await it.open("A.md")
    const three = await it.open("Other.md", "A.md")
    const remove = async () => {
      await one.locator(".topbar button[aria-label='More']").click()
      await one.locator("[role=menuitem]", { hasText: "Delete" }).click()
    }
    await remove()
    check(await until(async () => (await two.locator("main", { hasText: "This note does not exist" }).count()) > 0), "a note that is deleted in one window is gone in the other")
    await one.locator("[role=status] button", { hasText: "Undo" }).click()
    for (const [name, tab, pane] of [["the window that deleted it", one, "main"], ["the other window", two, "main"], ["the one with it beside another note", three, "[data-pane=side]"]]) check(await until(async () => (await shown(tab, pane)) === "a"), `after the undo it is shown in ${name}`)
    await two.locator("main .cm-content").click()
    await two.keyboard.press("ControlOrMeta+End")
    await two.keyboard.type("- two")
    check(await until(async () => it.read("A.md") === "- a\n- two" && (await shown(one)) === "a\ntwo" && (await shown(three, "[data-pane=side]")) === "a\ntwo"), "and what one types arrives in all")
    await one.locator("main .title [contenteditable]").click()
    await one.keyboard.press("ControlOrMeta+a")
    await one.keyboard.type("Renamed")
    await two.locator("main .cm-content").click()
    await two.keyboard.press("ControlOrMeta+End")
    await two.keyboard.type(" words")
    await one.keyboard.press("Enter")
    await two.keyboard.type(" more")
    await sleep(4000)
    const files = await (await fetch(`http://127.0.0.1:${it.target}/api/files`)).json()
    const texts = files.map((f) => `${f.path}: ${JSON.stringify(it.read(f.path))}`).join("; ")
    check(/two words more/.test(texts), `a new name in one window loses nothing that is typed in the other (${texts}; at ${two.url().split("/note/")[1]}, shown ${JSON.stringify(await shown(two))})`)
    // A new file under the old name, while both windows are at the new one.
    it.put("A.md", "- another\n")
    await sleep(1500)
    check(!/another/.test(await shown(two)), "and a new file with the old name does not get into it")
    check(!it.errors.length, `no errors of the pages ${it.errors.join(" | ").slice(0, 600)}`)
    await it.end()
  },
})
