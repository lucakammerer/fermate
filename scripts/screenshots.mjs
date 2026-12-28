import { Buffer } from "node:buffer"
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { URL } from "node:url"
import { chromium } from "playwright-core"

const base = process.env.FERMATE_URL ?? "http://127.0.0.1:4747"
// "site" makes the pictures of the website, from a server with FERMATE_SITE=1 and a demo vault. Any other word is a folder for those of the docs.
const forSite = process.argv[2] === "site"
const out = forSite ? "apps/web/site/shots" : (process.argv[2] ?? "docs/screenshots")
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
  { name: "menu", path: note, only: "mobile", action: (page) => page.locator(".menu-open").click() },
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
const box = (locator) => locator.boundingBox()
const phone = { width: 390, height: 844 }
const sitePictures = [
  { name: "app", path: "/", tabs: ["/", "/note/Linear%20Algebra/03%20Eigenvalues.md", "/review"], width: 1360, height: 900, scale: 1.65, clip: () => ({ x: 0, y: 0, width: 1360, height: 660 }) },
  { name: "app-phone", path: "/", ...phone, scale: 2, clip: () => ({ x: 0, y: 0, width: 390, height: 560 }) },
  {
    name: "cards",
    path: "/note/Rechnerarchitektur/04%20Pipelining.md",
    ...phone,
    scale: 2,
    clip: async (page) => {
      const lines = page.locator("main .cm-line")
      // The line with the cursor shows what was typed.
      await lines.filter({ hasText: "Forwarding" }).first().click()
      await page.keyboard.press("End")
      await page.keyboard.press("End")
      const from = await box(lines.filter({ hasText: "Kontrollhazard" }).first())
      const to = await box(lines.filter({ hasText: "Forwarding" }).first())
      return { x: 20, y: from.y, width: 350, height: to.y + to.height - from.y }
    },
  },
  { name: "exams", path: "/", ...phone, scale: 2, clip: (page) => box(page.locator("main .card", { hasText: "Prüfungen" })) },
  {
    name: "folder",
    path: "/note/Rechnerarchitektur/02%20RISC-V%20Assembler.md",
    ...phone,
    scale: 2,
    clip: async (page) => {
      await page.locator(".menu-open").click()
      const rows = page.locator("dialog[open] .side .nav")
      const from = await box(rows.filter({ hasText: "Rechnerarchitektur" }))
      const to = await box(rows.filter({ hasText: "Pipelining" }))
      return { x: 0, y: from.y, width: 310, height: to.y + to.height - from.y }
    },
  },
]

/** Chromium only writes WebP from a canvas. */
const webp = (page, png) =>
  page.evaluate(async (data) => {
    const picture = await window.createImageBitmap(await (await fetch(data)).blob())
    const canvas = Object.assign(document.createElement("canvas"), { width: picture.width, height: picture.height })
    canvas.getContext("2d").drawImage(picture, 0, 0)
    return canvas.toDataURL("image/webp", 0.85).split(",")[1]
  }, `data:image/png;base64,${png.toString("base64")}`)

const browser = await chromium.launch({ executablePath: browserPath() })
for (const theme of forSite ? ["light", "dark"] : []) {
  for (const p of sitePictures) {
    if (only && p.name !== only) continue
    const ctx = await browser.newContext({ httpCredentials, viewport: p, deviceScaleFactor: p.scale, colorScheme: theme, locale: "de-DE", timezoneId: "Europe/Berlin" })
    const page = await ctx.newPage()
    const root = new URL(base).pathname.replace(/\/$/, "")
    if (p.tabs) await ctx.addInitScript((tabs) => localStorage.setItem("fermate.tabs", JSON.stringify(tabs)), p.tabs.map((path, id) => ({ id: String(id), href: root + path })))
    await page.goto(base + p.path, { waitUntil: "networkidle" })
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(400)
    const clip = await p.clip?.(page)
    await page.waitForTimeout(400)
    const file = `${p.name}${theme === "dark" ? "-dark" : ""}.webp`
    writeFileSync(join(out, file), Buffer.from(await webp(page, await page.screenshot({ clip })), "base64"))
    await ctx.close()
  }
}
if (forSite && (!only || only === "og")) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, colorScheme: "light" })
  await page.goto(new URL("/", base).href, { waitUntil: "networkidle" })
  await page.screenshot({ path: "apps/web/site/public/og.jpg", type: "jpeg", quality: 82 })
}
for (const theme of forSite ? [] : ["light", "dark"]) {
  for (const vp of viewports) {
    const ctx = await browser.newContext({ httpCredentials, viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.scale, colorScheme: theme, locale: "en-GB" })
    await ctx.addInitScript((t) => {
      localStorage.setItem("fermate.theme", t)
      localStorage.setItem("fermate.lang", "en")
    }, theme)
    const page = await ctx.newPage()
    for (const p of pages) {
      if ((only && p.name !== only) || (p.only && p.only !== vp.name)) continue
      await page.evaluate(() => [window.sessionStorage, window.localStorage].forEach((s) => s.removeItem("fermate.tabs"))).catch(() => {})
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
