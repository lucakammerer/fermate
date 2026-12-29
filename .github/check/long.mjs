import { check, engine, note, run, setUp, sleep, until } from "./lib.mjs"

const bullets = (n) => Array.from({ length: n }, (_, i) => `${i % 5 ? "  " : ""}- line ${i} with some **bold** words and \`code\` >> an answer\n`).join("")
const paragraphs = (n) => Array.from({ length: n }, (_, i) => `Paragraph ${i} with some *words* in it and a [link](https://example.org/${i}), so that it is long enough to count.\n\n`).join("")
const docs = { "list of 300 KB": bullets(5000), "list of 600 KB": bullets(10_000), "list of 1 MB": bullets(17_000), "paragraphs of 600 KB": paragraphs(5000), "paragraphs of 1 MB": paragraphs(9000) }

await run({
  /** Somebody opens a long note, goes to its end and writes, five keys a second. */
  async "writing at the end of a long note"(web) {
    for (const rate of engine === "chromium" ? [1, 4, 6] : [1])
      for (const [name, text] of Object.entries(docs)) {
        const it = await setUp(web, { files: { "Long.md": `${text}- end` } })
        await sleep(800)
        const tab = await it.open("Long.md")
        if (rate > 1) await (await it.context.newCDPSession(tab)).send("Emulation.setCPUThrottlingRate", { rate })
        await tab.locator("main .cm-content").click()
        await tab.keyboard.press("ControlOrMeta+End")
        const took = await tab.locator("main .cm-content").evaluate(async (el) => {
          const { KeyboardEvent, performance, setTimeout, document } = el.ownerDocument.defaultView
          const took = { Enter: [], Backspace: [], letter: [] }
          const keys = ["Enter", "a", "b", "c", "Backspace", "d", "Enter", "e", "f", "Backspace", "Backspace", "g", "Enter", "h", "i", "j", "Backspace", "k", "Enter", "l"]
          for (const key of keys) {
            const start = performance.now()
            if (key.length === 1) document.execCommand("insertText", false, key)
            else el.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode: key === "Enter" ? 13 : 8, bubbles: true, cancelable: true }))
            took[key.length === 1 ? "letter" : key].push(Math.round(performance.now() - start))
            await new Promise((r) => setTimeout(r, Math.max(0, 200 - (performance.now() - start))))
          }
          return took
        })
        note(`${name}, ${rate}x slower: Enter ${took.Enter.join(" ")} | Backspace ${took.Backspace.join(" ")} | letters ${took.letter.join(" ")}`)
        await it.end()
      }
  },
  /** Whether the limit of 500 ms is enough for what it is for. */
  async "Enter twice at the end of a long note"(web) {
    if (engine !== "chromium") return
    for (const [name, text] of Object.entries(docs)) {
      const it = await setUp(web, { files: { "Long.md": `${text}- end` } })
      await sleep(800)
      const tab = await it.open("Long.md")
      await (await it.context.newCDPSession(tab)).send("Emulation.setCPUThrottlingRate", { rate: 6 })
      await tab.locator("main .cm-content").click()
      await tab.keyboard.press("ControlOrMeta+End")
      await tab.keyboard.press("Enter")
      await tab.keyboard.press("Enter")
      await tab.keyboard.type("X")
      const ok = await until(async () => /X$/.test(it.read("Long.md")), 40_000)
      const end = it.read("Long.md").slice(-16)
      check(ok && end.endsWith("- end\nX"), `${name}, 6x slower: Enter twice ends the list (${JSON.stringify(end)})`)
      await it.end()
    }
  },
  async "opening over a slow line"(web) {
    const files = {}
    for (let i = 0; i < 2000; i++) files[`Folder ${i % 40}/Note ${i}.md`] = `# Note ${i}\n\n- a >> b ${i}\n`
    const it = await setUp(web, { files })
    await sleep(3000)
    it.net.lag = 300
    const times = []
    for (let i = 0; i < 9; i++) {
      const tab = await it.tabOf()
      const start = Date.now()
      await tab.goto(it.url("Other.md"), { waitUntil: "commit" })
      await tab.locator("main .cm-line").first().waitFor()
      times.push(Date.now() - start)
      await tab.close()
    }
    times.sort((a, b) => a - b)
    note(`a note is shown after ${times[4]} ms (${times.join(" ")})`)
    await it.end()
  },
})
