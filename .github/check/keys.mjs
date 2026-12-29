import { browser, check, engine, note, run, setUp, shown, sleep, until } from "./lib.mjs"

const bullets = (n) => Array.from({ length: n }, (_, i) => `${i % 5 ? "  " : ""}- line ${i} with some **bold** words and \`code\` >> an answer\n`).join("")
const docs = {
  "small list": () => bullets(50),
  "list of 300 KB": () => bullets(5000),
  "list of 1.5 MB": () => bullets(25_000),
  "paragraphs of 1.5 MB": () => Array.from({ length: 12_000 }, (_, i) => `Paragraph ${i} with some *words* in it and a [link](https://example.org/${i}), so that it is long enough to count.\n\n`).join(""),
  "one paragraph of 200 KB": () => Array.from({ length: 2500 }, (_, i) => `Line ${i} with some *words* in it and **others**, but no empty line anywhere\n`).join(""),
  "one quote of 300 KB": () => Array.from({ length: 4000 }, (_, i) => `> - quoted ${i} with some *words* in it and **others**, for a while\n`).join(""),
}
const press = (tab, key, keyCode, times) =>
  tab.locator("main .cm-content").evaluate(
    async (el, [key, keyCode, times]) => {
      const { KeyboardEvent, performance } = el.ownerDocument.defaultView
      const ms = []
      for (let i = 0; i < times; i++) {
        const start = performance.now()
        el.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true }))
        ms.push(Math.round(performance.now() - start))
        // As fast as a key that is held down.
        await new Promise((r) => el.ownerDocument.defaultView.setTimeout(r, 33))
      }
      return ms
    },
    [key, keyCode, times],
  )

await run({
  async "how long a key takes"(web) {
    for (const rate of engine === "chromium" ? [1, 6] : [1])
      for (const [name, text] of Object.entries(docs)) {
        const it = await setUp(web, { files: { "Long.md": text() } })
        await sleep(1000)
        const tab = await it.open("Long.md")
        if (rate > 1) await (await it.context.newCDPSession(tab)).send("Emulation.setCPUThrottlingRate", { rate })
        await tab.locator("main .cm-content").click()
        await tab.keyboard.press("ControlOrMeta+End")
        // At once, before the browser has read the note up to here.
        const first = await press(tab, "Enter", 13, 6)
        const back = await press(tab, "Backspace", 8, 6)
        await sleep(3000)
        await tab.keyboard.type("- x")
        const enter = await press(tab, "Enter", 13, 2)
        await tab.keyboard.type("- some words to take away")
        const held = await press(tab, "Backspace", 8, 20)
        // An edit at the top makes all below it unread again.
        await tab.keyboard.press("ControlOrMeta+Home")
        await tab.keyboard.type("new ")
        await tab.keyboard.press("ControlOrMeta+End")
        const after = await press(tab, "Enter", 13, 4)
        note(`${name}, computer ${rate}x slower: Enter at once ${first.join(" ")} | Backspace ${back.join(" ")} | Enter later ${enter.join(" ")} | held Backspace ${held.join(" ")} | Enter after an edit at the top ${after.join(" ")}`)
        await it.end()
      }
  },
  /** The same clock as in the test of the branch. */
  async "keys on a slow computer"(web) {
    const it = await setUp(web)
    const slow = async (path, text, keys, want, before = "") => {
      it.put(path, text)
      await sleep(400)
      const tab = await it.open(path)
      await tab.locator("main .cm-content").click()
      await tab.keyboard.press("ControlOrMeta+End")
      await tab.keyboard.type(before)
      await tab.locator("main .cm-content").evaluate((el, keys) => {
        const now = Date.now
        let late = 0
        Date.now = () => now() + (late += 25)
        const { KeyboardEvent } = el.ownerDocument.defaultView
        for (const [key, keyCode] of keys) el.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true }))
      }, keys)
      await tab.keyboard.type("X")
      check(await until(async () => it.read(path) === want, 5000), `slow: ${path} (${JSON.stringify(it.read(path))}, wanted ${JSON.stringify(want)})`)
      await tab.close()
    }
    await slow("Enter twice.md", "- one", [["Enter", 13], ["Enter", 13]], "- one\nX")
    await slow("Enter and Backspace.md", "- one", [["Enter", 13], ["Backspace", 8]], "- one\n  X")
    await slow("Enter in a task.md", "- [ ] one", [["Enter", 13], ["Enter", 13]], "- [ ] one\nX")
    await slow("Numbers.md", "1. one", [["Enter", 13]], "1. one\n2. X")
    await slow("Enter then Home.md", "- one", [["Enter", 13], ["Home", 36]], "- one\n- X")
    await slow("Quote.md", "> one", [["Enter", 13]], "> one\n> X")
    await slow("Code.md", "```\n- a", [["Enter", 13]], "```\n- a\nX")
    await it.end()
  },
  /** With a real clock and a really slow computer. */
  async "a really slow computer"(web) {
    if (engine !== "chromium") return
    const it = await setUp(web)
    const wrong = []
    for (let i = 0; i < 6; i++) {
      it.put(`S${i}.md`, `${bullets(400)}- one`)
      await sleep(300)
      const tab = await it.open(`S${i}.md`)
      await (await it.context.newCDPSession(tab)).send("Emulation.setCPUThrottlingRate", { rate: 20 })
      await tab.locator("main .cm-content").click()
      await tab.keyboard.press("ControlOrMeta+End")
      await tab.keyboard.press("Enter")
      await tab.keyboard.type("two")
      await tab.keyboard.press("Enter")
      await tab.keyboard.press("Enter")
      await tab.keyboard.type("X")
      if (!(await until(async () => it.read(`S${i}.md`).endsWith("- one\n- two\nX"), 30_000))) wrong.push(JSON.stringify(it.read(`S${i}.md`).slice(-40)))
      await tab.close()
    }
    check(!wrong.length, `Enter twice ends a list, 20x slower: ${wrong.length} of 6 wrong ${wrong.join(" ")}`)
    await it.end()
  },
  async "undo and the menu are as before"(web) {
    const it = await setUp(web, { files: { "U.md": "- one\n" } })
    const tab = await it.open("U.md")
    await tab.locator("main .cm-content").click()
    await tab.keyboard.press("ControlOrMeta+End")
    await tab.keyboard.type("- two")
    await tab.keyboard.press("Enter")
    await tab.keyboard.type("three")
    await tab.keyboard.press("Backspace")
    await tab.keyboard.press("ControlOrMeta+z")
    await tab.keyboard.press("ControlOrMeta+z")
    await tab.keyboard.press("ControlOrMeta+z")
    note(`after three undos ${JSON.stringify(await shown(tab))}`)
    await tab.keyboard.press("ControlOrMeta+End")
    await tab.keyboard.press("Enter")
    await tab.keyboard.type("[[Oth")
    await tab.locator(".cm-tooltip-autocomplete li").first().waitFor()
    await sleep(200)
    await tab.keyboard.press("Backspace")
    await sleep(300)
    check((await tab.locator(".cm-tooltip-autocomplete li").count()) > 0, "Backspace keeps the menu of links open")
    await tab.keyboard.press("Enter")
    check(await until(async () => /\[\[Other\]\]/.test(it.read("U.md"))), `Enter takes the link (${JSON.stringify(it.read("U.md"))})`)
    await it.end()
  },
})
