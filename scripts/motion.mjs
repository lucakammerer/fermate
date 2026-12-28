/* global PointerEvent, requestAnimationFrame, setTimeout */
// Stops every motion at 25, 50 and 75 % and puts the pictures side by side, to look at them. Changes nothing for good.
//   CHROME_PATH=... FERMATE_URL=http://127.0.0.1:4762 node scripts/motion.mjs [folder] [name of a motion ...]
// Needs a running app with the vault of `pnpm demo`.
import { mkdirSync, writeFileSync } from "node:fs"
import { chromium } from "playwright-core"

const base = process.env.FERMATE_URL ?? "http://127.0.0.1:5173"
const [folder = ".run/motion", ...names] = process.argv.slice(2)
const note = "/note/Rechnerarchitektur/Caches.md"
const course = "/courses?course=Lineare%20Algebra"

/** Where a motion begins, what is done before it, what starts it. `turn` starts it in the middle of the one before, `until` is what it waits for, `back` takes back what it changed. `null` is one that the size of the window has not. */
const MOTIONS = {
  // First, because opening a note unfolds its course.
  fold: ["/", [], (phone) => (phone ? null : ".fold[aria-expanded=false]")],
  push: ["/", [], ".entry"],
  pop: ["/", [".entry"], ".topbar .btn[aria-label=Zurück]", { until: "main .hero" }],
  swap: [course, [], (phone) => (phone ? ".dock a[href$='/notes']" : ".side a[href*='course=Rechnerarchitektur']")],
  learn: ["/", [], ".hero"],
  stop: ["/", [".hero"], ".study header .btn.alt", { until: "main .hero" }],
  turned: ["/", [".hero"], ".study header .btn.alt", { turn: 0.4, until: "main .hero" }],
  // From places without a card.
  learnCourse: [course, [], "main .in > .btn"],
  stopCourse: [course, ["main .in > .btn"], ".study header .btn.alt", { until: "main .stats" }],
  learnBar: ["/notes", [], (phone) => (phone ? ".dock a[href$='/review']" : ".side a[href$='/review']")],
  reveal: ["/review", [], ".act button"],
  good: ["/review", [".act button"], ".rate button:nth-child(3)", { back: ".study header [aria-label=Rückgängig]" }],
  undo: ["/review", [".act button", ".rate button:nth-child(1)"], ".study header [aria-label=Rückgängig]", { until: ".rate" }],
  settings: ["/", [], (phone) => (phone ? ".topbar [aria-label=Einstellungen]" : ".side-in > button:not(.search)")],
  palette: ["/", [], (phone) => (phone ? ".dock button" : ".search")],
  menu: [note, [], ".topbar [aria-haspopup=menu]:last-of-type"],
  dialog: ["/courses", [], ".head .btn"],
  // Deletes a note and takes it back.
  notice: [note, [".topbar [aria-haspopup=menu]:last-of-type"], ".menu .bad", { until: ".toast", back: ".toast button" }],
  cards: [note, [], ".topbar [aria-pressed]"],
  beside: [note, [".topbar [aria-haspopup=menu]:last-of-type"], ".menu button"],
}

const press = (page, selector) => page.evaluate((s) => document.querySelector(s).click(), selector)
const settle = (page) => page.waitForFunction(() => document.getAnimations().every((a) => a.effect.getTiming().iterations === Infinity || a.playState !== "running"))
/** Starts a motion as a pointer does, which is on a link before it is pressed, and holds it. Returns how long it takes. */
const hold = (page, selector, until = "body") =>
  page.evaluate(async ([s, there]) => {
    const el = document.querySelector(s)
    el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }))
    await new Promise((r) => setTimeout(r, 80))
    el.click()
    do await new Promise(requestAnimationFrame)
    while (!document.querySelector(there))
    window.held = document.getAnimations().filter((a) => a.effect.getTiming().iterations !== Infinity)
    await Promise.all(window.held.map((a) => a.ready))
    // One that was turned back runs towards its beginning.
    window.at = window.held.map((a) => (a.playbackRate < 0 ? a.currentTime : null))
    for (const a of window.held) a.pause()
    return Math.max(0, ...window.held.map((a) => a.effect.getComputedTiming().endTime))
  }, [selector, until])
const seek = (page, ms) => page.evaluate((t) => window.held.forEach((a, i) => (a.currentTime = window.at[i] === null ? Math.min(t, a.effect.getComputedTiming().endTime) : Math.max(0, window.at[i] - t))), ms)
const release = (page) => page.evaluate(() => window.held.forEach((a) => a.finish()))

mkdirSync(folder, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
for (const [width, height] of [[1440, 900], [390, 844]]) {
  const sheets = new Map()
  for (const colorScheme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme, locale: "de-DE", hasTouch: width < 500 })
    page.on("pageerror", (e) => console.error(e))
    for (const [name, [path, before, last, { turn, until, back } = {}]] of Object.entries(MOTIONS)) {
      const selector = typeof last === "string" ? last : last(width < 500)
      if (!selector || (names.length && !names.includes(name))) continue
      await page.goto(base + path)
      await page.waitForSelector(before[0] ?? selector)
      for (const [i, s] of before.entries()) {
        if (turn && i === before.length - 1) await seek(page, (await hold(page, s)) * turn)
        else await press(page, s)
        if (!turn) await settle(page)
      }
      await page.waitForSelector(selector)
      const ms = await hold(page, selector, until)
      for (const part of [0.25, 0.5, 0.75]) {
        await seek(page, ms * part)
        sheets.set(name, [...(sheets.get(name) ?? []), (await page.screenshot({ type: "jpeg", quality: 80 })).toString("base64")])
      }
      await release(page)
      if (back) await Promise.all([page.waitForResponse((r) => r.request().method() === "POST" && !r.url().endsWith("/grade")), press(page, back)])
      await settle(page)
      const left = await page.locator("#app [inert][aria-hidden]").count()
      if (left) console.error(`${name}: ${left} pictures are left behind`)
      console.log(`${width} ${colorScheme} ${name}: ${Math.round(ms)} ms`)
    }
    await page.close()
  }
  const page = await browser.newPage({ viewport: { width: 1500, height: 500 } })
  for (const [name, shots] of sheets) {
    await page.setContent(`<body style="margin:0;display:grid;align-content:start;grid-template-columns:repeat(${width < 500 ? 6 : 3},1fr);gap:8px;background:#888">${shots.map((s) => `<img style="width:100%" src="data:image/jpeg;base64,${s}">`).join("")}`)
    writeFileSync(`${folder}/${name}-${width}.png`, await page.screenshot({ fullPage: true }))
  }
  await page.close()
}
await browser.close()
