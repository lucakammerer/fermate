import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { launch } from "./lib.mjs"

const dirs = { old: resolve(process.env.OLD_REPO), new: resolve(".") }
let port = 5000
const servers = []
async function start(which, env = {}, args = []) {
  const p = ++port
  const s = spawn("node", [join(dirs[which], "packages/cli/dist/fermate.js"), "serve", "--port", `${p}`, ...args], { env: { ...process.env, FERMATE_WEB_DIR: join(dirs[which], "apps/web/dist"), ...env }, stdio: ["ignore", "ignore", "inherit"] })
  servers.push(s)
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${p}/api/health`).then((r) => r.ok, () => false)) break
    await sleep(100)
  }
  return `http://127.0.0.1:${p}`
}
const browser = await launch()
const say = (...x) => console.log(...x)
const open = async (o = {}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 700 }, locale: "en-GB", ...o })
  context.setDefaultTimeout(8000)
  return context
}
const part = async (name, fn) => {
  say(`== ${process.env.BROWSER}: ${name}`)
  await fn().catch((e) => say(`     PROBLEM ${e.message.split("\n").slice(0, 4).join(" / ")}`))
}
const vaultOf = () => {
  const dir = mkdtempSync(join(tmpdir(), "check-"))
  const write = (p, t) => (mkdirSync(dirname(join(dir, p)), { recursive: true }), writeFileSync(join(dir, p), t))
  for (let i = 1; i <= 60; i++) write(`Long/Lecture ${String(i).padStart(2, "0")}.md`, `# Lecture ${String(i).padStart(2, "0")}\n\n- q${i} >> a${i}\n`)
  for (let i = 1; i <= 30; i++) write(`Course/Part ${String(i).padStart(2, "0")}.md`, `# Part ${i}\n\n- p${i} >> a\n`)
  write("Course/course.md", "---\ntitle: Course\nexam: 2027-02-01\n---\n# Course\n")
  write("Aaa.md", `# Aaa\n\n- What is long? >> ${"A long answer with many words. ".repeat(30)}\n`)
  return dir
}
const tree = (page) => page.locator(".tree").evaluate((el) => Math.round(el.scrollTop))

const urls = {}
for (const k of ["old", "new"]) {
  const vault = vaultOf()
  urls[k] = await start(k, {}, ["--vault", vault])
}

await part("the sidebar with a long folder", async () => {
  for (const k of ["old", "new"]) {
    for (const pinned of [false, true]) {
      const context = await open()
      const page = await context.newPage()
      if (pinned) await page.addInitScript(() => localStorage.setItem("fermate.pins", JSON.stringify(["Long/Lecture 40.md"])))
      await page.goto(`${urls[k]}/note/Long/Lecture%2030.md`, { waitUntil: "networkidle" })
      await sleep(500)
      const row = page.locator(".tree a.sub", { hasText: "Lecture 40" })
      await row.scrollIntoViewIfNeeded()
      await page.locator(".tree").evaluate((el) => (el.scrollTop += 150))
      const before = await tree(page)
      await row.click()
      await sleep(900)
      const after = await tree(page)
      const seen = await row.evaluate((el) => { const [a, b] = [el.getBoundingClientRect(), el.closest(".tree").getBoundingClientRect()]; return a.top >= b.top && a.bottom <= b.bottom })
      say(`     ${k}, note ${pinned ? "pinned" : "not pinned"}: click on a row that is seen, scroll ${before} -> ${after}, the row is ${seen ? "seen" : "OUT OF VIEW"}`)
      await context.close()
    }
    const context = await open()
    const page = await context.newPage()
    await page.goto(`${urls[k]}/note/Course/Part%2015.md`, { waitUntil: "networkidle" })
    await sleep(500)
    const folder = page.locator(".tree button.nav", { hasText: "Long" })
    await folder.click()
    await sleep(600)
    const row = page.locator(".tree a.sub", { hasText: "Lecture 20" })
    await row.scrollIntoViewIfNeeded()
    const y0 = (await row.boundingBox()).y
    await row.click()
    await sleep(900)
    say(`     ${k}, from one folder to another: the row goes from y ${Math.round(y0)} to ${Math.round((await row.boundingBox()).y)}`)
    const s0 = await tree(page)
    await page.locator(".tree").evaluate((el) => (el.scrollTop = 0))
    await folder.click()
    await sleep(600)
    say(`     ${k}, fold a folder at the top: scroll 0 -> ${await tree(page)} (was ${s0})`)
    await context.close()
  }
})

await part("a phone held sideways", async () => {
  for (const [width, height] of [[844, 390], [667, 375], [568, 320], [1280, 500]]) {
    for (const k of ["old", "new"]) {
      const context = await open({ viewport: { width, height }, ...(process.env.BROWSER === "firefox" ? {} : { hasTouch: true }) })
      const page = await context.newPage()
      await page.goto(`${urls[k]}/review?path=Aaa.md`, { waitUntil: "networkidle" })
      const button = page.locator("button", { hasText: "Show answer" })
      const isFree = (l) => l.evaluate((el) => { const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return `${r.bottom <= innerHeight ? "inside" : `ends ${Math.round(r.bottom - innerHeight)} below`}, ${el.contains(hit) ? "free" : "COVERED"}` })
      const a = await isFree(button)
      await page.keyboard.press("Space")
      await sleep(700)
      const grades = []
      for (const g of ["Again", "Easy"]) grades.push(await isFree(page.locator(".rate button", { hasText: g })))
      const sheet = await page.locator("main .sheet:not([inert])").evaluate((el) => { const s = [el, ...el.querySelectorAll("*")].find((x) => x.scrollHeight > x.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(x).overflowY)); if (s) s.scrollTop = 1e5; return `${Math.round(el.getBoundingClientRect().height)} high, ${s ? "scrolls" : "does not scroll"}` })
      say(`     ${width}x${height} ${k}: answer ${a}; grades ${grades.join("; ")}; card ${sheet}`)
      await context.close()
    }
  }
})

await part("the study plan without a connection", async () => {
  for (const k of ["old", "new"]) {
    const context = await open()
    const page = await context.newPage()
    await page.goto(urls[k], { waitUntil: "networkidle" })
    await context.setOffline(true)
    await page.locator("main a", { hasText: "Study plan" }).first().click()
    await sleep(1500)
    const retry = page.locator("main button", { hasText: "Try again" })
    const isThere = await retry.isVisible()
    await context.setOffline(false)
    if (isThere) await retry.click()
    await sleep(1500)
    say(`     ${k}: says so ${isThere}; with a connection again: ${(await page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 90)}`)
    await page.route("**/api/plan", (r) => r.fulfill({ status: 500, json: { error: "x" } }))
    await page.goto(urls[k], { waitUntil: "networkidle" })
    await page.locator("main a", { hasText: "Study plan" }).first().click()
    await sleep(1200)
    say(`     ${k}: the server has an error: ${(await page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 90)}`)
    await context.close()
  }
})

const demo = await start("new", { FERMATE_DEMO: "1" })
const write = async (page, text) => {
  await page.locator("main .cm-content").click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type(text)
}
const body = (page) => page.locator("main .cm-content").innerText()

await part("two tabs in two languages", async () => {
  const context = await open()
  const [de, en] = [await context.newPage(), await context.newPage()]
  await de.goto(`${demo}/demo/note/%C3%9Cbungsgruppe.md`, { waitUntil: "networkidle" })
  await en.goto(`${demo}/en/demo/note/Study%20Group.md`, { waitUntil: "networkidle" })
  say("     cookies", JSON.stringify((await context.cookies()).map((c) => [c.name, c.path])))
  await write(de, " DEUTSCH")
  await write(en, " ENGLISCH")
  await sleep(1500)
  await Promise.all([de.reload({ waitUntil: "networkidle" }), en.reload({ waitUntil: "networkidle" })])
  await sleep(500)
  const [a, b] = [await body(de), await body(en)]
  say(`     after a reload: German has its text ${a.includes("DEUTSCH")}, not the other ${!a.includes("ENGLISCH")}; English has its text ${b.includes("ENGLISCH")}, not the other ${!b.includes("DEUTSCH")}`)
  // Pinned and lately opened notes.
  await de.evaluate(() => localStorage.setItem("fermate.pins", JSON.stringify(["Lineare Algebra/Eigenwerte.md"])))
  await de.reload({ waitUntil: "networkidle" })
  await en.reload({ waitUntil: "networkidle" })
  const row = en.locator(".tree [data-flip^='pin '] a")
  say(`     a note pinned in German, in the English sidebar: ${JSON.stringify(await row.allInnerTexts())}`)
  if (await row.count()) {
    await row.first().click()
    await sleep(800)
    say(`     a click on it: ${(await en.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 90)}`)
  }
  await en.goto(`${demo}/en/demo/`, { waitUntil: "networkidle" })
  await en.keyboard.press("ControlOrMeta+k")
  await sleep(500)
  say(`     search in English without a word: ${(await en.locator("dialog[open]").innerText()).replace(/\s+/g, " ").slice(0, 200)}`)
  say(`     keys: ${await en.evaluate(() => [...Object.keys(localStorage), "|", ...Object.keys(sessionStorage)].join(" "))}`)
  await context.close()
})

await part("another language right after typing", async () => {
  const context = await open()
  const page = await context.newPage()
  await page.goto(`${demo}/demo/note/%C3%9Cbungsgruppe.md`, { waitUntil: "networkidle" })
  await write(page, " SCHNELL")
  await page.locator(".side button.nav", { hasText: "Einstellungen" }).click()
  await page.locator("dialog[open] button, dialog[open] label", { hasText: "English" }).first().click()
  await page.waitForURL(/\/en\/demo\//)
  await page.waitForLoadState("networkidle")
  say(`     now at ${new URL(page.url()).pathname}, ${await page.evaluate(() => document.documentElement.lang)}`)
  await page.goBack({ waitUntil: "networkidle" })
  await sleep(1200)
  say(`     back at ${decodeURIComponent(new URL(page.url()).pathname)}: the text is there ${(await body(page)).includes("SCHNELL")}`)
  await page.goto(`${demo}/demo/note/%C3%9Cbungsgruppe.md`, { waitUntil: "networkidle" })
  say(`     and after loading it again ${(await body(page)).includes("SCHNELL")}`)
  await context.close()
})

await part("from the website into the demo and back", async () => {
  const context = await open()
  const page = await context.newPage()
  for (const [site, other, name] of [["/", "English", "Einstellungen"], ["/en", "Deutsch", "Settings"]]) {
    await page.goto(demo + site, { waitUntil: "networkidle" })
    const frame = page.frameLocator(".window iframe")
    say(`     ${site}: the window has ${await frame.locator("html").getAttribute("data-demo")}, inside ${await page.locator(".window iframe").evaluate((el) => `${el.clientWidth}x${el.clientHeight}`)}`)
    await frame.locator(".side button.nav", { hasText: name }).click()
    await frame.locator("dialog[open] button, dialog[open] label", { hasText: other }).first().click()
    await sleep(2000)
    say(`     ${site}: after another language in the window ${await frame.locator("html").getAttribute("data-demo")}, the page is ${new URL(page.url()).pathname}`)
    await page.locator(".lead [data-open]").click()
    await page.waitForURL(/demo/)
    await sleep(800)
    say(`     ${site}: opened in full ${new URL(page.url()).pathname}`)
    await page.locator(".side button.nav", { hasText: /End demo|Demo beenden/ }).click()
    await sleep(1500)
    say(`     ${site}: ended at ${new URL(page.url()).pathname}, the window has ${await page.frameLocator(".window iframe").locator("html").getAttribute("data-base")}`)
  }
  await context.close()
})

await part("old addresses", async () => {
  const context = await open({ locale: "en-GB" })
  const page = await context.newPage()
  await page.addInitScript(() => (localStorage.setItem("fermate.lang", "en"), sessionStorage.setItem("fermate.site", "/en")))
  const errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  for (const path of ["/demo", "/demo/", "/demo/note/Lineare%20Algebra/Eigenwerte.md", "/demo/pdf/Rechnerarchitektur/Speicherhierarchie.pdf", "/demo/review", "/en/demo/note/Lineare%20Algebra/Eigenwerte.md", "/en/demo/pdf/Computer%20Architecture/Memory%20Hierarchy.pdf"]) {
    await page.goto(demo + path, { waitUntil: "networkidle" })
    await sleep(300)
    say(`     ${path}: ${await page.evaluate(() => `${document.documentElement.lang} ${document.title}`)} | ${(await page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 70)} ${errors.splice(0).join()}`)
  }
  if (process.env.BROWSER === "chromium") {
    await page.goto(`${demo}/demo/`, { waitUntil: "networkidle" })
    await page.evaluate(async () => {
      const cache = await caches.open("fermate-v4")
      await cache.put(new URL("/demo/index.html", location.href), new Response("<html>OLD PAGE</html>", { headers: { "Content-Type": "text/html" } }))
      await navigator.serviceWorker.register("/demo/sw.js", { scope: "/demo/" })
      await navigator.serviceWorker.ready
    })
    await sleep(800)
    for (const path of ["/demo/", "/en/demo/"]) {
      await page.goto(demo + path, { waitUntil: "networkidle" })
      say(`     with a service worker from before, ${path}: ${await page.evaluate(() => `${document.documentElement.dataset.demo}, controlled ${!!navigator.serviceWorker.controller}`)}`)
    }
  }
  await context.close()
})

await browser.close()
for (const s of servers) s.kill()
process.exit(0)
