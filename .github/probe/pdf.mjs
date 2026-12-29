/* global document */
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { chromium } from "playwright-core"

const [html, out] = process.argv.slice(2)
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const page = await browser.newPage()
await page.goto(pathToFileURL(html).href)
await page.evaluate(() => document.fonts.ready)
await page.pdf({ path: join(out, "Memory Hierarchy.pdf"), preferCSSPageSize: true, printBackground: true })
await browser.close()
