import { renameSync } from "node:fs"
import { check, join, note, rmSync, run, setUp, shown, sleep, type, until } from "./lib.mjs"

await run({
  async "names that change outside"(web) {
    for (const back of [0, 300, 700, 1500]) {
      const it = await setUp(web, { files: { "A.md": "- a\n" } })
      const tab = await it.open("A.md")
      await type(tab, "- mine")
      renameSync(join(it.vault, "A.md"), join(it.vault, "B.md"))
      let name = "B.md"
      if (back) {
        await sleep(back)
        renameSync(join(it.vault, "B.md"), join(it.vault, "A.md"))
        name = "A.md"
      }
      await sleep(4000)
      const seen = await shown(tab)
      check(seen === "a\nmine", `typed, then renamed outside${back ? ` and back after ${back} ms` : ""}: the page still has it (${JSON.stringify(seen)}, at ${tab.url().split("/note/")[1]}, disk ${name} ${JSON.stringify(it.read(name))}, conflict ${await tab.locator("main [role=alert]").count()})`)
      await it.end()
    }
    const it = await setUp(web, { files: { "A.md": "- a\n", "B.md": "- b\n" } })
    const tab = await it.open("A.md", "B.md")
    renameSync(join(it.vault, "A.md"), join(it.vault, "T.md"))
    renameSync(join(it.vault, "B.md"), join(it.vault, "A.md"))
    renameSync(join(it.vault, "T.md"), join(it.vault, "B.md"))
    await sleep(4000)
    const [main, side] = [await shown(tab), await shown(tab, "[data-pane=side]")]
    note(`two names swapped: main ${JSON.stringify(main)}, side ${JSON.stringify(side)}, at ${tab.url().split("/note/")[1]}`)
    await type(tab, "- typed")
    await sleep(2500)
    const disk = ["A.md", "B.md"].map((p) => it.read(p))
    check(disk.some((t) => t.startsWith("- a\n")) && disk.some((t) => t.startsWith("- b\n")), `and typing then replaces neither note (${JSON.stringify(disk)})`)
    await it.end()
  },
  /** How often the last look at the disk is overtaken, with answers that take up to 0.6 s. */
  async "an uneven line"(web) {
    const it = await setUp(web)
    it.net.uneven = 600
    let stuck = 0
    let stale = 0
    const n = 25
    for (let i = 0; i < n; i++) {
      it.put(`U${i}.md`, "- a\n")
      await sleep(300)
      const tab = await it.open(`U${i}.md`)
      rmSync(join(it.vault, `U${i}.md`))
      await sleep(600 + i * 40)
      it.put(`U${i}.md`, "- b\n")
      if (!(await until(async () => (await shown(tab)) === "b", 6000))) (await tab.locator("main", { hasText: "This note does not exist" }).count()) ? stuck++ : stale++
      await tab.close()
    }
    note(`a file that goes and comes back over an uneven line: ${stuck} of ${n} still missing after 6 s, ${stale} with other text`)
    await it.end()
  },
})
