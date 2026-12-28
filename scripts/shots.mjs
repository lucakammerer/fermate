/* global addEventListener, sessionStorage, getComputedStyle, PerformanceObserver, scrollTo, innerWidth, innerHeight, Image, location */
import { mkdirSync, writeFileSync } from "node:fs"
import { chromium } from "playwright-core"

const url = "http://127.0.0.1:4747"
const out = ".run/shots"
mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
const SIZES = [[1440, 900], [1024, 768], [390, 844], [320, 700]]
const jpeg = { type: "jpeg", quality: 82 }

const open = async (width, height, colorScheme, path, more = {}) => {
  const page = await browser.newPage({ viewport: { width, height }, colorScheme, locale: path === "/en" ? "en-GB" : "de-DE", hasTouch: width < 500, isMobile: width < 500, deviceScaleFactor: 1, ...more })
  page.on("pageerror", (e) => console.log("ERROR", path, width, e.message))
  page.on("console", (m) => ["error", "warning"].includes(m.type()) && console.log(m.type(), path, width, m.text().slice(0, 300)))
  await page.addInitScript(() => {
    window.cls = 0
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (window.cls += e.hadRecentInput ? 0 : e.value))).observe({ type: "layout-shift", buffered: true })
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (window.lcp = `${Math.round(e.startTime)} ms ${e.element?.tagName}`))).observe({ type: "largest-contentful-paint", buffered: true })
  })
  await page.goto(url + path, { waitUntil: "networkidle" })
  await page.waitForTimeout(900)
  return page
}
const montage = async (name, shots, columns) => {
  const page = await browser.newPage({ viewport: { width: 1500, height: 500 } })
  await page.setContent(`<body style="margin:0;display:grid;align-content:start;align-items:start;grid-template-columns:repeat(${columns},1fr);gap:8px;background:#888">${shots.map((s) => `<img style="width:100%" src="data:image/jpeg;base64,${s.toString("base64")}">`).join("")}`)
  writeFileSync(`${out}/${name}.jpg`, await page.screenshot({ fullPage: true, ...jpeg }))
  await page.close()
}
const contrast = async (page, selector) => {
  for (const el of await page.locator(selector).all()) {
    if (!(await el.isVisible())) continue
    await el.scrollIntoViewIfNeeded()
    const color = await el.evaluate((e) => getComputedStyle(e).color)
    const style = await page.addStyleTag({ content: "" }).catch(() => null)
    await style?.dispose()
    await el.evaluate((e) => e.style.setProperty("color", "transparent", "important"))
    await page.waitForTimeout(250)
    const shot = await el.screenshot()
    await el.evaluate((e) => e.style.removeProperty("color"))
    const lab = await browser.newPage()
    const worst = await lab.evaluate(async ([data, color]) => {
      const img = new Image()
      img.src = data
      await img.decode()
      const c = document.createElement("canvas")
      c.width = img.width
      c.height = img.height
      const x = c.getContext("2d")
      const lum = (d, i) => [0.2126, 0.7152, 0.0722].reduce((s, f, k) => { const v = d[i + k] / 255; return s + f * (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) }, 0)
      x.fillStyle = color
      x.fillRect(0, 0, 1, 1)
      const fg = lum(x.getImageData(0, 0, 1, 1).data, 0)
      x.drawImage(img, 0, 0)
      const d = x.getImageData(0, 0, c.width, c.height).data
      let w = 99
      for (let i = 0; i < d.length; i += 4) { const bg = lum(d, i); w = Math.min(w, (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)) }
      return w
    }, [`data:image/png;base64,${shot.toString("base64")}`, color])
    await lab.close()
    console.log(`  ${worst < 4.5 ? "LOW " : "ok  "}${worst.toFixed(1)} ${selector} "${(await el.textContent()).trim().slice(0, 30)}"`)
  }
}

for (const path of ["/", "/en"]) {
  const lang = path === "/" ? "de" : "en"
  for (const [width, height] of SIZES) {
    for (const theme of ["light", "dark"]) {
      const name = `${lang}-${width}-${theme}`
      const page = await open(width, height, theme, path)
      await page.screenshot({ path: `${out}/${name}-first.jpg`, ...jpeg })
      if (path === "/" && (width === 1440 || width === 390)) {
        const shots = []
        for (const [i, id] of ["line", "plan", "learn", "pdf", "folder"].entries()) {
          if (width > 820) await page.locator(".features h3 button").nth(i).click()
          await page.locator(`#${id}`).evaluate((e) => scrollTo(0, e.getBoundingClientRect().top + window.scrollY - (innerHeight - e.offsetHeight) / 2))
          const box = async () => shots.push(width > 820 ? await page.locator(".features").screenshot(jpeg) : await page.screenshot(jpeg))
          await page.waitForTimeout(1500)
          await box()
          await page.waitForTimeout(1700)
          await box()
          await page.waitForTimeout(3800)
          await box()
        }
        await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
        await page.waitForTimeout(400)
        await page.screenshot({ path: `${out}/${name}-end.jpg`, ...jpeg })
        await montage(`scenes-${width}-${theme}`, shots, width > 820 ? 3 : 6)
      }
      const cls = await page.evaluate(() => [window.cls.toFixed(4), window.lcp, document.documentElement.scrollWidth - innerWidth])
      console.log(name, "cls", cls[0], "lcp", cls[1], "sideways", cls[2])
      await page.close()
      const calm = await open(width, height, theme, path, { reducedMotion: "reduce" })
      for (let y = 0; y < 6000; y += 500) await calm.evaluate((y) => scrollTo(0, y), y)
      await calm.evaluate(() => scrollTo(0, 0))
      await calm.waitForTimeout(200)
      await calm.screenshot({ path: `${out}/${name}-full.jpg`, fullPage: true, ...jpeg })
      if (path === "/") {
        for (const s of [".top nav a", ".lead h1", ".lead p", ".more", ".caption span", ".caption a", ".done span", "footer span", "footer a", ".says p", ".rate span"]) await contrast(calm, s)
        const small = await calm.evaluate(() => [...document.querySelectorAll("a, button, input")].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 44).map((e) => `${e.textContent.trim()} ${e.getBoundingClientRect().height}`))
        if (small.length) console.log("  SMALL", small.join(" | "))
      }
      await calm.close()
    }
  }
}

for (const [width, height] of [[1440, 900], [390, 844]]) {
  const shots = []
  for (const back of [false, true]) {
    for (const part of [0.25, 0.5, 0.75]) {
      const page = await open(width, height, "light", "/")
      await page.addInitScript(() => {
        addEventListener("pagereveal", async (e) => {
          const part = Number(sessionStorage.getItem("part"))
          console.log(`reveal ${location.pathname} ${!!e.viewTransition}`)
          if (!e.viewTransition || !part) return
          await e.viewTransition.ready
          const held = document.getAnimations().filter((a) => a.timeline === document.timeline && a.effect.getComputedTiming().endTime !== Infinity)
          held.forEach((a) => a.pause())
          const end = Math.max(...held.map((a) => a.effect.getComputedTiming().endTime))
          held.forEach((a) => (a.currentTime = end * part))
          window.held = true
        })
      })
      if (!back) await page.evaluate((p) => sessionStorage.setItem("part", p), part)
      await page.locator(".go [data-open]").click()
      await page.waitForURL("**/demo/**")
      if (back) {
        await page.waitForTimeout(1500)
        await page.evaluate((p) => sessionStorage.setItem("part", p), part)
        await page.goBack({ waitUntil: "commit" })
      }
      const held = await page.waitForFunction(() => window.held, null, { timeout: 5000 }).catch(() => null)
      if (!held) console.log("no transition", width, back, part)
      shots.push(await page.screenshot(jpeg))
      await page.close()
    }
  }
  await montage(`transition-${width}`, shots, width > 820 ? 3 : 6)
}
const privacy = await open(1440, 900, "light", "/datenschutz", { reducedMotion: "reduce" })
await privacy.screenshot({ path: `${out}/datenschutz.jpg`, fullPage: true, ...jpeg })
await browser.close()
