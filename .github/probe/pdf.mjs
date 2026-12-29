import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { chromium } from "playwright-core"

const [html, out] = process.argv.slice(2)
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const page = await browser.newPage()
await page.goto(pathToFileURL(html).href)
await page.evaluate(() => document.fonts.ready)
const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString("latin1")
// Of the same length, as the places of everything are counted in it.
writeFileSync(join(out, "Memory Hierarchy.pdf"), pdf.replace(/(?<=\/Creator \()[^\n]*?(?=\)\n)/, (by) => "Fermate".padEnd(by.length)), "latin1")
await browser.close()
