// The bar above a note on the smallest phone, with pictures: node check/bar.mjs <ref>
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import playwright from "playwright-core"
const ref = process.argv[2]
const vault = mkdtempSync(join(tmpdir(), "check-"))
const long = "Grundlagen der Rechnerarchitektur und Betriebssysteme im Wintersemester"
for (const [dir, title] of [["Kurz", "BWL"], ["Lang", long]]) {
  mkdirSync(join(vault, dir))
  writeFileSync(join(vault, dir, "course.md"), `---\ntitle: ${title}\nexam_mode: true\n---\n# ${title}\n`)
  writeFileSync(join(vault, dir, "Note.md"), `# ${long} und noch viel mehr Text\n\n${Array.from({ length: 120 }, (_, i) => `- q${i} >> a\n`).join("")}`)
}
writeFileSync(join(vault, "Free.md"), `# ${"Donaudampfschifffahrtsgesellschaft".repeat(3)}\n\n- q >> a\n`)
const port = 4950
const server = spawn(process.execPath, ["packages/cli/dist/fermate.js", "serve", "--port", String(port)], { env: { ...process.env, FERMATE_VAULT: vault, FERMATE_WEB_DIR: "apps/web/dist" }, stdio: "inherit" })
while (!(await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null))) await sleep(50)
mkdirSync("pictures", { recursive: true })
for (const engine of ["chromium", "firefox", "webkit"]) {
  const browser = await playwright[engine].launch()
  for (const locale of ["de-DE", "en-US"]) for (const colorScheme of ["light", "dark"]) for (const big of [false, true]) {
    const context = await browser.newContext({ viewport: { width: 320, height: 640 }, hasTouch: true, colorScheme, locale })
    const tab = await context.newPage()
    for (const note of ["Kurz/Note.md", "Lang/Note.md", "Free.md"]) {
      await tab.goto(`http://127.0.0.1:${port}/note/${note}`, { waitUntil: "networkidle" })
      // Text twice as large, as when only the text is zoomed.
      if (big) await tab.evaluate(() => {
        const all = [...document.querySelectorAll("body *")].map((e) => [e, parseFloat(getComputedStyle(e).fontSize)])
        for (const [e, size] of all) e.style.fontSize = `${size * 2}px`
      })
      await sleep(200)
      const m = await tab.evaluate(() => {
        const seen = (s) => [...document.querySelectorAll(s)].filter((e) => e.checkVisibility() && e.getBoundingClientRect().width)
        const buttons = seen(".topbar button").map((e) => [e.getAttribute("aria-label"), e.getBoundingClientRect()])
        const a = seen(".topbar .path a")[0]
        const box = a?.getBoundingClientRect()
        const clipped = document.querySelector(".topbar .path").getBoundingClientRect()
        return {
          course: a && Math.round(Math.min(box.right, clipped.right) - Math.max(box.left, clipped.left)),
          whole: a?.scrollWidth,
          high: a && [Math.round(box.height), document.querySelector(".topbar").offsetHeight],
          buttons: buttons.map(([name, b]) => `${name} ${Math.round(b.left)}-${Math.round(b.right)}`),
          outside: buttons.filter(([, b]) => b.right > innerWidth + 0.5 || b.left < 0).length,
          overlap: buttons.some(([, b], i) => i && b.left < buttons[i - 1][1].right - 0.5),
          pageWide: document.documentElement.scrollWidth > innerWidth || document.querySelector("main").scrollWidth > document.querySelector("main").clientWidth,
        }
      })
      const name = `${engine} ${locale} ${colorScheme} ${big ? "200" : "100"} ${note.replace("/", " ").replace(".md", "")}`
      if (colorScheme === "light" || m.outside) console.log(`RESULT ${ref} ${name}: ${JSON.stringify(m)}`)
      if (engine === "chromium" && locale === "de-DE") await tab.screenshot({ path: `pictures/${ref} ${name}.png`.replaceAll(" ", "_").replaceAll("work/", ""), clip: { x: 0, y: 0, width: 320, height: 200 } })
    }
    await context.close()
  }
  await browser.close()
}
server.kill()
process.exit()
