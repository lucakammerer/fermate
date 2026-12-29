// Whether what is typed right before a tab closes arrives at once, and if not, with the next visit.
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import playwright from "playwright-core"

const vault = ".run/demo-vault"
const engine = process.env.BROWSER
const browser = await playwright[engine].launch()
const found = {}
for (const serviceWorkers of ["block", "allow"]) {
  const context = await browser.newContext({ locale: "en-US", serviceWorkers })
  const visit = async (path) => {
    const tab = await context.newPage()
    await tab.goto(`http://127.0.0.1:4747/note/${path}`)
    await tab.waitForSelector("main .cm-content")
    return tab
  }
  for (let i = 0; i < 40; i++) {
    const path = `close-${serviceWorkers}-${i}.md`
    const read = () => readFileSync(join(vault, path), "utf8")
    writeFileSync(join(vault, path), "- a\n")
    await new Promise((r) => setTimeout(r, 200))
    const log = []
    const start = Date.now()
    const tab = await visit(path)
    for (const e of ["request", "requestfailed", "requestfinished"]) tab.on(e, (r) => r.method() === "PUT" && log.push(`${Date.now() - start} ${e} ${JSON.stringify(r.postDataJSON()?.content)}`))
    await tab.locator(".cm-content").click()
    await tab.keyboard.press("ControlOrMeta+End")
    await tab.keyboard.type("- last words")
    log.push(`${Date.now() - start} close`)
    await Promise.all([tab.waitForEvent("close"), tab.close({ runBeforeUnload: true })])
    log.push(`${Date.now() - start} closed`)
    const until = async (ms) => {
      for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (read() === "- a\n- last words") return true
      return false
    }
    let how = "at once"
    if (!(await until(3000))) {
      log.push(`on the disk ${JSON.stringify(read())}`)
      const again = await visit(path)
      how = (await until(4000)) ? "next visit" : "lost"
      log.push(`then ${JSON.stringify(read())}`)
      await again.close()
      console.log(`CLOSE ${engine} ${path} ${how}: ${log.join(" | ")}`)
    }
    const key = `${serviceWorkers} ${how}`
    found[key] = (found[key] ?? 0) + 1
  }
  await context.close()
}
console.log(`CLOSE ${engine} ${JSON.stringify(found)}`)
await browser.close()
