// Takes the picture of the README and those of links to the website, all from what visitors see:
//   pnpm build && FERMATE_DEMO=1 node packages/cli/dist/fermate.js serve --port 4751
//   pnpm demo .run/en --reset --from demo/en && node packages/cli/dist/fermate.js serve --vault .run/en --port 4752
//   CHROME_PATH=... node scripts/screenshots.mjs
import { chromium } from "playwright-core"

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })

async function picture(path, url, locale, [width, height], style = "") {
  const page = await browser.newPage({ viewport: { width, height }, colorScheme: "light", locale, reducedMotion: "reduce", bypassCSP: true })
  await page.goto(url, { waitUntil: "networkidle" })
  if (style) await page.addStyleTag({ content: style })
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path })
  await page.close()
}

/** The first screen of the website, without what can only be clicked. */
const FIRST = `
  .top nav, .go, .caption { display: none }
  .top { position: absolute; inset: 24px 0 auto }
  .top .wide, .land .wide { max-width: none; padding: 0 60px }
  .top .name { gap: 14px; font-size: 30px }
  .top .name img { width: 46px; height: 46px }
  .land { margin-top: 0; padding-top: 128px }
  h1 { max-width: none; font-size: 56px }
  .lead p { font-size: 26px }
  .valley { margin-top: 44px }`

await picture("apps/web/site/public/og.png", "http://127.0.0.1:4751/", "de-DE", [1200, 630], FIRST)
await picture("apps/web/site/public/og-en.png", "http://127.0.0.1:4751/en", "en-GB", [1200, 630], FIRST)
// For the settings of the repository on GitHub.
await picture(".run/github.png", "http://127.0.0.1:4751/en", "en-GB", [1280, 640], FIRST)
await picture("docs/today.png", "http://127.0.0.1:4752/", "en-GB", [1440, 900])
await browser.close()
