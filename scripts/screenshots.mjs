// Takes the pictures of the README and of links to the website from two running apps with the sample data:
//   pnpm demo .run/de --reset && node packages/cli/dist/fermate.js serve --vault .run/de --port 4751
//   pnpm demo .run/en --reset --from demo-vault && node packages/cli/dist/fermate.js serve --vault .run/en --port 4752
//   CHROME_PATH=... node scripts/screenshots.mjs
import { readFileSync, writeFileSync } from "node:fs"
import { chromium } from "playwright-core"

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const sign = readFileSync("apps/web/public/icon.svg", "utf8").replace(/<rect[^>]*>/, "")
const { name } = JSON.parse(readFileSync("brand.json", "utf8"))

async function app(port, locale, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: "light", locale })
  await page.goto(`http://127.0.0.1:${port}`, { waitUntil: "networkidle" })
  const picture = await page.screenshot()
  await page.close()
  return picture
}

/** The app looks into a picture with the sign and what it is about. */
async function link(path, picture, [first, second], width, height) {
  const page = await browser.newPage({ viewport: { width, height } })
  await page.setContent(`<style>
    body { margin: 0; height: ${height}px; overflow: hidden; position: relative; background: #f4b92f; color: #191713; font-family: -apple-system, system-ui; }
    svg { position: absolute; left: 51px; top: 40px; width: 142px; }
    div { position: absolute; left: 72px; bottom: 64px; font-size: 33px; font-weight: 500; line-height: 40px; letter-spacing: -0.012em; }
    b { display: block; margin-bottom: 22px; font-size: 58px; font-weight: 700; line-height: 1; letter-spacing: -0.02em; }
    img { position: absolute; left: 500px; top: 72px; border-radius: 18px; }
  </style>${sign}<div><b>${name}</b>${first}<br>${second}</div><img src="data:image/png;base64,${picture.toString("base64")}">`)
  await page.evaluate(() => document.querySelector("img").decode())
  await page.screenshot({ path })
  await page.close()
}

const [german, english] = [await app(4751, "de-DE", 1180), await app(4752, "en-GB", 1180)]
await link("apps/web/site/public/og.png", german, ["Mitschreiben und für", "die Prüfung lernen"], 1200, 630)
await link("apps/web/site/public/og-en.png", english, ["Take notes and study", "for the exam"], 1200, 630)
// For the settings of the repository on GitHub.
await link(".run/github.png", english, ["Notes and flashcards", "on plain Markdown"], 1280, 640)
writeFileSync("docs/today.png", await app(4752, "en-GB", 1440))
await browser.close()
