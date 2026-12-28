import { existsSync, mkdirSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright-core"

const base = process.env.FERMATE_URL ?? "http://127.0.0.1:4747"
const out = process.argv[2] ?? "docs/screenshots"
const only = process.argv[3]
mkdirSync(out, { recursive: true })

function browserPath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  const cache = join(homedir(), ".cache/ms-playwright")
  const dir = existsSync(cache) ? readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-")).sort().pop() : undefined
  return dir ? join(cache, dir, "chrome-headless-shell-linux64/chrome-headless-shell") : undefined
}

const note = "/note/Linear%20Algebra/03%20Eigenvalues.md"
const pages = [
  { name: "today", path: "/" },
  { name: "study", path: "/review", action: (page) => page.keyboard.press("Space") },
  { name: "note", path: note },
  { name: "plan", path: "/plan" },
  { name: "courses", path: "/courses" },
  { name: "notes", path: "/notes", only: "mobile" },
  {
    name: "note-and-pdf",
    path: "/note/Rechnerarchitektur/03%20Caches.md?side=Rechnerarchitektur%2FCaches%20in%20a%20Nutshell.pdf",
    only: "desktop",
    action: async (page) => {
      await page.waitForSelector("[data-pane=side] .textLayer span")
      await page.waitForTimeout(600)
    },
  },
  {
    name: "search",
    path: note,
    only: "desktop",
    action: async (page) => {
      await page.keyboard.press("ControlOrMeta+k")
      await page.keyboard.type("eigen")
      await page.waitForSelector("#found .hit b")
    },
  },
]
const viewports = [
  { name: "desktop", width: 1440, height: 900, scale: 1 },
  { name: "mobile", width: 390, height: 844, scale: 2 },
]

// With FERMATE_PASSWORD the browser logs in.
const httpCredentials = process.env.FERMATE_PASSWORD ? { username: "fermate", password: process.env.FERMATE_PASSWORD } : undefined
const browser = await chromium.launch({ executablePath: browserPath() })
for (const theme of ["light", "dark"]) {
  for (const vp of viewports) {
    const ctx = await browser.newContext({ httpCredentials, viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.scale, colorScheme: theme, locale: "en-GB" })
    await ctx.addInitScript((t) => {
      localStorage.setItem("fermate.theme", t)
      localStorage.setItem("fermate.lang", "en")
    }, theme)
    const page = await ctx.newPage()
    for (const p of pages) {
      if ((only && p.name !== only) || (p.only && p.only !== vp.name)) continue
      await page.goto(base + p.path, { waitUntil: "networkidle" })
      await page.waitForTimeout(300)
      await p.action?.(page)
      await page.waitForTimeout(250)
      await page.screenshot({ path: join(out, `${p.name}-${vp.name}-${theme}.jpg`), quality: 86, type: "jpeg" })
    }
    await ctx.close()
  }
}
await browser.close()
console.log(`screenshots written to ${out}`)
