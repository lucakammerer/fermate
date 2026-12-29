// What a typed date becomes, in a plain field and in the settings of a course.
import playwright from "playwright-core"

const browser = await playwright[process.env.BROWSER].launch()
const page = await browser.newPage({ locale: "en-GB" })
const typed = async (name) => {
  const log = []
  for (const key of ["0", "3", "0", "2", "2", "0", "3", "1", "Tab"]) {
    await page.keyboard.press(key)
    await page.waitForTimeout(60)
    log.push(`${key}: ${await page.evaluate(() => `${document.querySelector("input[type=date]").value || "-"} ${document.activeElement.type ?? document.activeElement.tagName}`)}`)
  }
  console.log(`DATE ${process.env.BROWSER} ${name}: ${log.join(" | ")}`)
}
await page.setContent('<input type="date"><input>')
await page.focus("input")
await typed("plain, empty")
await page.setContent('<input type="date" value="2027-01-20"><input>')
await page.focus("input")
await typed("plain, with a day")
await page.goto("http://127.0.0.1:4747/courses?course=Linear%20Algebra&exam", { waitUntil: "networkidle" })
await typed("course")
await page.screenshot({ path: ".run/date.png" })
await browser.close()
