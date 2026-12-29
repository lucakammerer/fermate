// The website while its parts come late: node recheck/site.mjs, after the build of the web app
import { join } from "node:path"
import { chromium } from "playwright-core"

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
let failed = 0
const check = (name, is, wanted) => {
  const ok = JSON.stringify(is) === JSON.stringify(wanted)
  if (!ok) failed++
  console.log(ok ? "ok  " : "FAIL", name, ok ? "" : JSON.stringify({ is, wanted }))
}
async function visit(name, run, { path = "/", ...options } = {}) {
  const scenes = Promise.withResolvers()
  const demo = Promise.withResolvers()
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, ...options })
  const errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.route("http://localhost/**", async (route) => {
    const { pathname } = new URL(route.request().url())
    if (pathname === "/demo/") return route.fulfill(await demo.promise)
    if (pathname.includes("scenes-")) await scenes.promise
    await route.fulfill({ path: join("apps/web/dist/site", { "/": "index.html", "/en": "en.html" }[pathname] ?? pathname) })
  })
  await page.goto(`http://localhost${path}`, { waitUntil: "commit" })
  await run(page, scenes.resolve, demo.resolve)
  check(`${name}: errors`, errors, [])
  await page.close()
}
const app = { contentType: "text/html", body: "<!doctype html><html data-demo><p>app</p></html>" }
const texts = (page) => page.locator("#try, #cards dt").allInnerTexts()
const ready = (page) => page.locator(".features h3 button").first().waitFor()

await Promise.all([
  ...["/", "/en"].map((path) => visit(`cleared before the scenes ${path}`, async (page, scenes) => {
    await page.locator("#try").fill("")
    scenes()
    await ready(page)
    await page.waitForTimeout(1500)
    check(`cleared stays empty ${path}`, (await page.locator("#try").innerText()).trim(), "")
    await page.locator("#try").pressSequentially("a >> b")
    check(`and makes a card ${path}`, await texts(page), ["a >> b", "a"])
  }, { path })),
  visit("only clicked before the scenes", async (page, scenes) => {
    const line = await page.locator("#try").innerText()
    await page.locator("#try").click()
    scenes()
    await ready(page)
    await page.waitForTimeout(3000)
    check("a click keeps the whole line", (await texts(page))[0], line)
    await page.keyboard.press("End")
    await page.keyboard.type(" x")
    check("and typing goes on at the caret", (await texts(page))[0], `${line} x`)
  }),
  visit("typed while the line writes itself", async (page, scenes) => {
    scenes()
    await ready(page)
    await page.locator("#line").scrollIntoViewIfNeeded()
    await page.waitForTimeout(1100)
    await page.locator("#try").click()
    await page.keyboard.press("Control+A")
    await page.keyboard.type("q >> r")
    await page.waitForTimeout(2500)
    check("typing ends the scene", await texts(page), ["q >> r", "q"])
  }),
  visit("slider moved before the scenes", async (page, scenes) => {
    await page.locator(".features > ul > li").nth(1).evaluate((li) => { document.querySelector(".features .on").classList.remove("on"); li.classList.add("on") })
    await page.locator("#plan input").fill("15")
    scenes()
    await ready(page)
    await page.waitForTimeout(3500)
    check("the slider stays", await page.locator("#plan input").inputValue(), "15")
  }),
  visit("a demo that comes after 13 seconds", async (page, scenes, demo) => {
    scenes()
    const state = () => page.evaluate(() => [document.querySelector("iframe").hidden, document.querySelector(".window p").hidden])
    await page.waitForTimeout(8000)
    check("no message after 8 s", (await state())[1], true)
    await page.waitForTimeout(3500)
    check("a message after 11 s", await state(), [true, false])
    demo(app)
    await page.waitForTimeout(1500)
    check("the app when it comes", await state(), [false, true])
  }),
  visit("a demo that is full", async (page, scenes, demo) => {
    scenes()
    demo({ status: 503, contentType: "text/plain", body: "full" })
    await page.locator(".window p").waitFor()
    check("a message at once", true, true)
  }),
  visit("less motion", async (page, scenes) => {
    const line = await page.locator("#try").innerText()
    scenes()
    await ready(page)
    check("whole pictures", [(await texts(page))[0], await page.locator("#folder.before").count(), await page.locator("#pdf").getAttribute("data-step")], [line, 0, "3"])
  }, { reducedMotion: "reduce" }),
])
await browser.close()
process.exit(failed ? 1 : 0)
