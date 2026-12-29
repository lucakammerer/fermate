// Pictures of the bar above a note on narrow phones.
import { mkdirSync } from "node:fs"
import { chromium } from "playwright-core"

const browser = await chromium.launch()
mkdirSync(".run/bar", { recursive: true })
const notes = { algebra: "Linear Algebra/03 Eigenvalues.md", caches: "Rechnerarchitektur/03 Caches.md", inbox: "Inbox.md" }
for (const width of [320, 360, 390])
  for (const colorScheme of ["light", "dark"])
    for (const [name, path] of Object.entries(notes)) {
      const page = await browser.newPage({ viewport: { width, height: 640 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, colorScheme, locale: "de-DE" })
      await page.goto(`http://127.0.0.1:4747/note/${encodeURIComponent(path)}`, { waitUntil: "networkidle" })
      const parts = await page.locator(".topbar").first().evaluate((bar) => [...bar.querySelectorAll("button, .path, .path a")].filter((el) => el.offsetWidth).map((el) => `${el.className || el.tagName} "${el.innerText.trim()}" ${el.offsetWidth}x${el.offsetHeight}${el.scrollWidth > el.offsetWidth ? ` of ${el.scrollWidth}` : ""}`))
      if (colorScheme === "light") console.log(`BAR ${width} ${name}: ${parts.join(" | ")}`)
      await page.screenshot({ path: `.run/bar/${width}-${name}-${colorScheme}.png` })
      await page.close()
    }
await browser.close()
