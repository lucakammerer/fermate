import { existsSync, mkdirSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright-core"

const base = process.env.GYRUS_URL ?? "http://127.0.0.1:4747"
const out = process.argv[2] ?? "docs/screenshots"
const only = process.argv[3]
mkdirSync(out, { recursive: true })

function browserPath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  const cache = join(homedir(), ".cache/ms-playwright")
  const dir = existsSync(cache) ? readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-")).sort().pop() : undefined
  return dir ? join(cache, dir, "chrome-headless-shell-linux64/chrome-headless-shell") : undefined
}

const pages = [
  { name: "dashboard", path: "/" },
  { name: "review", path: "/review", reveal: true },
  { name: "note", path: "/note/Linear%20Algebra/03%20Eigenvalues.md" },
  { name: "planner", path: "/plan" },
  { name: "courses", path: "/courses" },
  { name: "pdf", path: "/pdf/Rechnerarchitektur/Caches%20in%20a%20Nutshell.pdf", desktopOnly: true },
  {
    name: "side-pane",
    path: "/note/Linear%20Algebra/02%20Linear%20Maps.md",
    desktopOnly: true,
    action: async (page) => {
      await page.waitForSelector(".cm-embed-block .card-body li")
      await page.locator(".cm-wikilink", { hasText: "01 Vector Spaces" }).first().click({ modifiers: ["Shift"] })
      await page.waitForTimeout(700)
    },
  },
  {
    name: "slash-menu",
    path: "/note/Inbox.md",
    desktopOnly: true,
    action: async (page) => {
      await page.locator(".cm-content").click()
      await page.keyboard.press("Control+End")
      await page.keyboard.type("\n- Mitochondria /")
      await page.waitForSelector(".cm-tooltip-autocomplete li")
    },
  },
]
const viewports = [
  { name: "desktop", width: 1440, height: 900, scale: 1 },
  { name: "mobile", width: 390, height: 844, scale: 2 },
]

const browser = await chromium.launch({ executablePath: browserPath() })
for (const theme of ["light", "dark"]) {
  for (const vp of viewports) {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.scale, colorScheme: theme, locale: "en-GB" })
    await ctx.addInitScript((t) => {
      localStorage.setItem("gyrus.theme", t)
      localStorage.setItem("gyrus.lang", "en")
    }, theme)
    const page = await ctx.newPage()
    for (const p of pages) {
      if (only && p.name !== only) continue
      if (p.desktopOnly && vp.name === "mobile") continue
      await page.goto(base + p.path, { waitUntil: "networkidle" })
      await page.waitForTimeout(p.name === "pdf" ? 900 : 300)
      if (p.action) await p.action(page)
      if (p.reveal) {
        await page.keyboard.press("Space")
        await page.waitForTimeout(150)
      }
      await page.screenshot({ path: join(out, `${p.name}-${vp.name}-${theme}.png`) })
      if (p.name === "slash-menu") {
        await page.keyboard.press("Escape")
        for (let i = 0; i < 17; i++) await page.keyboard.press("Backspace")
        await page.waitForTimeout(900)
      }
    }
    await ctx.close()
  }
}
await browser.close()
console.log(`screenshots written to ${out}`)
