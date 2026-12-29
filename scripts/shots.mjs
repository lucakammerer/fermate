/* eslint-disable */
/* global addEventListener, sessionStorage, getComputedStyle, PerformanceObserver, scrollTo, innerWidth, innerHeight, setTimeout, Image */
import { mkdirSync, writeFileSync } from "node:fs"
import { chromium, firefox, webkit } from "playwright-core"

const url = "http://127.0.0.1:4747"
const out = ".run/shots"
mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
const SIZES = [[2560, 1440], [1920, 1080], [1440, 900], [1024, 768], [390, 844], [320, 700]]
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
      if (path === "/en" && (theme === "dark" || ![1440, 390].includes(width))) continue
      const name = `${lang}-${width}-${theme}`
      const page = await open(width, height, theme, path)
      await page.screenshot({ path: `${out}/${name}-first.jpg`, ...jpeg })
      if (path === "/" && (width === 1440 || width === 390)) {
        const shots = []
        for (const [i, id] of ["line", "plan", "learn", "pdf", "folder"].entries()) {
          if (width > 820) await page.locator(".features h3 button").nth(i).click()
          await page.locator(`#${id}`).evaluate((e) => scrollTo(0, e.getBoundingClientRect().top + window.scrollY - (innerHeight - e.offsetHeight) / 2))
          const box = async () => shots.push(width > 820 ? await page.locator(".features").screenshot(jpeg) : await page.screenshot(jpeg))
          await page.waitForTimeout(i === 3 ? 2150 : 1500)
          await box()
          await page.waitForTimeout(1700)
          await box()
          await page.waitForTimeout(3800)
          await box()
        }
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
        for (const s of [".top a", ".lead h1", ".lead p", ".more", ".caption span", ".caption a", ".done span", "footer span", "footer a", ".says p", ".rate span"]) await contrast(calm, s)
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
          const held = document.getAnimations()
          held.forEach((a) => a.pause())
          const ends = held.map((a) => Number(a.effect.getComputedTiming().endTime)).filter((t) => t < 1e6)
          const end = Math.max(...ends)
          held.forEach((a) => { try { a.currentTime = end * part } catch {} })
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

const log = (...a) => console.log("@", ...a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const IDS = ["line", "plan", "learn", "pdf", "folder"]
const state = (page) => page.evaluate(() => {
  const q = (s) => document.querySelector(s)
  return { line: q("#try").textContent, plan: q("#plan input").value, learn: `${[...document.querySelectorAll("#learn article")].findIndex((x) => x.classList.contains("now"))} ${q("#learn").classList.contains("asks") ? "asks" : "open"}`, pdf: `${q("#pdf").dataset.step} ${q("#pdf [data-text]").textContent}`, folder: q("#folder").classList.contains("before") ? "before" : "after" }
})
const show = async (page, i, part = 0.5) => {
  const b = page.locator(".features h3 button").nth(i)
  if (await b.count()) await b.click()
  await page.evaluate(([id, part]) => { const e = document.getElementById(id); scrollTo(0, e.getBoundingClientRect().top + window.scrollY - (innerHeight - e.offsetHeight) * part) }, [IDS[i], part])
}
const fresh = async (b, width, height, before, more = {}) => {
  const page = await b.newPage({ viewport: { width, height }, locale: "de-DE", ...more })
  page.on("pageerror", (e) => console.log("ERROR", e.message))
  await before?.(page)
  await page.goto(url, { waitUntil: "commit" })
  await page.waitForSelector("footer", { state: "attached" })
  await sleep(1500)
  return page
}
for (const [name, b] of [["chromium", browser], ["firefox", await firefox.launch()], ["webkit", await webkit.launch()]]) {
  const step = async (what, fn) => { try { await fn() } catch (e) { log("FAILED", name, what, e.message.slice(0, 300)) } }
  await step("late", async () => {
    const page = await fresh(b, 1440, 900, (p) => p.route(/scenes-.*\.js/, async (r) => { await sleep(5000); await r.continue() }))
    await page.evaluate(() => scrollTo(0, document.querySelector("#line").getBoundingClientRect().top + window.scrollY - 200))
    await page.locator("#try").click()
    await page.keyboard.press("ControlOrMeta+a")
    await page.keyboard.type("Rang einer Matrix >> Dimension des Bildes der linearen Abbildung", { delay: 80 })
    const right = (await state(page)).line
    await sleep(3500)
    log(name, "1 late scenes", right, "later", (await state(page)).line, "card", await page.locator("#cards").innerText())
    await page.close()
  })
  await step("low", async () => {
    for (const [w, h] of [[844, 340], [1280, 340], [320, 180]]) {
      const page = await fresh(b, w, h)
      for (let i = 0; i < 5; i++) { await show(page, i); await sleep(i === 2 ? 6500 : 4500) }
      log(name, `2 low ${w}x${h}`, await state(page))
      await page.close()
    }
  })
  await step("rewind", async () => {
    const page = await fresh(b, 390, 844)
    for (const i of [1, 2, 3]) {
      await show(page, i); await sleep(6000)
      const a = (await state(page))[IDS[i]]
      await page.evaluate((id) => { const e = document.getElementById(id); scrollTo(0, e.getBoundingClientRect().top + window.scrollY + e.offsetHeight * 0.55) }, IDS[i]); await sleep(300)
      await page.evaluate(() => scrollTo(0, 0)); await sleep(300)
      await show(page, i); await sleep(300)
      log(name, "4 rewind", IDS[i], a, "after it was away", (await state(page))[IDS[i]])
    }
    await page.close()
    const wide = await fresh(b, 1440, 900)
    await show(wide, 3); await sleep(6000)
    const a = (await state(wide)).pdf
    await wide.locator(".features h3 button").nth(3).click(); await sleep(300)
    log(name, "4 click again", a, "->", (await state(wide)).pdf); await sleep(6000)
    log(name, "4 end", (await state(wide)).pdf)
    await wide.close()
  })
  await step("demo", async () => {
    for (const [kind, act] of Object.entries({ full: (r) => r.fulfill({ status: 503, contentType: "text/plain", body: "voll" }), refused: (r) => r.abort("connectionrefused"), hangs: async (r) => { await sleep(14000); await r.continue().catch(() => {}) } })) {
      const page = await fresh(b, 1280, 800, (p) => p.route(/\/demo\/$/, act))
      await sleep(10000)
      const m = () => page.evaluate(() => { const p = document.querySelector(".window p"); return { hidden: p.hidden, top: Math.round(p.getBoundingClientRect().top + 72), text: p.textContent, frame: document.querySelector("iframe").hidden } })
      log(name, "7 demo", kind, await m())
      if (kind === "hangs") { await page.screenshot({ path: `${out}/${name}-demo-hangs.jpg`, ...jpeg }); await sleep(5500); log(name, "7 it came late", await m()) }
      await page.close()
    }
  })
  await step("text200", async () => {
    for (const [w, h] of [[1280, 800], [390, 844]]) {
      const page = await fresh(b, w, h, null, { reducedMotion: "reduce" })
      await page.evaluate(() => { const all = [...document.querySelectorAll("body, body *")].map((e) => [e, parseFloat(getComputedStyle(e).fontSize)]); for (const [e, s] of all) e.style.fontSize = `${s * 2}px` })
      const shots = []
      for (let i = 0; i < (w > 820 ? 5 : 1); i++) {
        if (w > 820) await page.locator(".features h3 button").nth(i).click()
        await sleep(700)
        log(name, "9 text200", `${w}`, i, await page.evaluate(() => ({ sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, over: [...document.querySelectorAll("a, button, p, span, h1, h2, h3, .sheet, .scene, .btn")].filter((e) => e.offsetParent && (e.scrollHeight > e.clientHeight + 3 || e.scrollWidth > e.clientWidth + 1) && getComputedStyle(e).display !== "inline").map((e) => `${e.className || e.nodeName}:${e.textContent.trim().slice(0, 18)}`).slice(0, 14) })))
        shots.push(w > 820 ? await page.locator(".features").screenshot(jpeg) : await page.screenshot({ fullPage: true, ...jpeg }))
        if (!i) writeFileSync(`${out}/${name}-text200-${w}.jpg`, await page.screenshot({ fullPage: true, ...jpeg }))
      }
      if (w > 820 && name === "chromium") await montage("text200-scenes", shots, 3)
      await page.close()
    }
  })
  await step("nojs", async () => {
    for (const [w, h] of [[1280, 800], [390, 844]]) {
      const page = await b.newPage({ viewport: { width: w, height: h }, javaScriptEnabled: false, locale: "de-DE" })
      await page.goto(url)
      await page.screenshot({ path: `${out}/${name}-nojs-${w}.jpg`, fullPage: true, ...jpeg })
      await page.close()
    }
  })
  if (name === "chromium") {
    await step("touch", async () => {
      for (const [i, y] of [[0, 600], [1, 600], [2, 600], [3, 600]]) {
        const page = await fresh(b, 390, 844, null, { hasTouch: true, isMobile: true })
        const cdp = await page.context().newCDPSession(page)
        await page.evaluate((id) => { const e = document.getElementById(id); scrollTo(0, e.getBoundingClientRect().top + window.scrollY - 400) }, IDS[i])
        await sleep(400)
        await cdp.send("Input.synthesizeScrollGesture", { x: 200, y, yDistance: -250, gestureSourceType: "touch", speed: 900 })
        const a = (await state(page))[IDS[i]]
        await sleep(6500)
        log("3 finger", IDS[i], a, "later", (await state(page))[IDS[i]])
        await page.close()
      }
    })
    await step("take", async () => {
      const page = await fresh(b, 1440, 900)
      await show(page, 0); await sleep(1200)
      await page.locator("#try").click()
      const mid = await page.evaluate(() => [document.querySelector("#try").textContent, getSelection().anchorOffset])
      await page.keyboard.press("End"); await page.keyboard.type(" XYZ", { delay: 30 }); await sleep(3000)
      log("click while it writes", mid, "->", (await state(page)).line)
      await page.locator(".features h3 button").first().click(); await sleep(1500)
      log("its point does not take it away", (await state(page)).line)
      await show(page, 2); await sleep(700)
      log("answer before it is shown", await page.evaluate(() => getComputedStyle(document.querySelector(".pile .now p")).visibility))
      await page.locator("#learn .act > .btn").click(); await sleep(300)
      log("pressed", (await state(page)).learn, await page.evaluate(() => [document.activeElement.textContent, getComputedStyle(document.querySelector(".pile .now p")).visibility]))
      await page.close()
    })
    await step("print", async () => {
      const page = await fresh(b, 1280, 800, null, { colorScheme: "dark" })
      await page.pdf({ path: `${out}/print.pdf`, format: "A4" })
      await page.close()
    })
    await step("forced", async () => {
      const page = await fresh(b, 1280, 800, null, { forcedColors: "active", reducedMotion: "reduce" })
      const shots = [await page.screenshot(jpeg)]
      for (let i = 0; i < 5; i++) { await show(page, i); await sleep(500); shots.push(await page.screenshot(jpeg)) }
      await montage("forced", shots, 3)
      await page.close()
    })
    await step("focus", async () => {
      const page = await fresh(b, 1440, 900)
      await show(page, 0)
      await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); await page.locator(".features h3 button").nth(0).focus(); await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab")
      await page.locator(".features h3 button").nth(3).hover(); await sleep(500)
      await page.locator(".features").screenshot({ path: `${out}/focus-hover.jpg`, ...jpeg })
      await page.close()
    })
  } else {
    await step("look", async () => {
      for (const [w, h] of [[2560, 1440], [1440, 900], [390, 844]]) {
        const page = await fresh(b, w, h, null, { reducedMotion: "reduce" })
        await page.screenshot({ path: `${out}/${name}-${w}-first.jpg`, ...jpeg })
        if (w === 1440) { const shots = []; for (let i = 0; i < 5; i++) { await show(page, i); await sleep(400); shots.push(await page.locator(".features").screenshot(jpeg)) }; await montage(`${name}-scenes`, shots, 3) }
        else await page.screenshot({ path: `${out}/${name}-${w}-full.jpg`, fullPage: true, ...jpeg })
        await page.evaluate(() => scrollTo(0, 700)); await sleep(500)
        log(name, w, "11 bar below", await page.evaluate(() => getComputedStyle(document.querySelector(".top")).backgroundColor))
        await page.evaluate(() => scrollTo(0, 0)); await sleep(500)
        log(name, w, "11 bar at the top", await page.evaluate(() => getComputedStyle(document.querySelector(".top")).backgroundColor))
        await page.close()
      }
    })
    await b.close()
  }
}
await browser.close()
