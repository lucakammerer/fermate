// Takes the picture of the README from a running app with the sample data of `pnpm demo --reset`.
//   CHROME_PATH=... FERMATE_URL=http://127.0.0.1:4747 node scripts/screenshots.mjs
import { chromium } from "playwright-core"

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "light", locale: "de-DE" })
await page.goto(process.env.FERMATE_URL ?? "http://127.0.0.1:4747", { waitUntil: "networkidle" })
await page.screenshot({ path: "docs/today.png" })
await browser.close()
