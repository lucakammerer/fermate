/* eslint-disable */
import { mkdirSync, writeFileSync } from "node:fs"
import * as pw from "playwright-core"

const name = process.env.BROWSER
const url = "http://127.0.0.1:4747"
const out = ".run/check"
mkdirSync(out, { recursive: true })
const browser = await pw[name].launch()
const jpeg = { type: "jpeg", quality: 78 }
const log = (...a) => console.log("@", ...a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const open = async (width, height, { path = "/", before, wait = "load", rest = 700, errors = true, ...more } = {}) => {
  const phone = Math.min(width, height) < 500 && more.phone !== false && !more.deviceScaleFactor
  delete more.phone
  const ctx = await browser.newContext({ viewport: { width, height }, locale: path === "/en" ? "en-GB" : "de-DE", ...(phone ? { hasTouch: true, ...(name === "firefox" ? {} : { isMobile: true }) } : {}), ...more })
  const page = await ctx.newPage()
  if (errors) {
    page.on("pageerror", (e) => log("PAGEERROR", path, `${width}x${height}`, e.message))
    page.on("console", (m) => ["error", "warning"].includes(m.type()) && log("CONSOLE", m.type(), path, `${width}x${height}`, m.text().slice(0, 260)))
    page.on("response", (r) => r.status() >= 400 && log("HTTP", r.status(), r.url()))
  }
  if (more.javaScriptEnabled !== false)
    await page.addInitScript(() => {
      window.cls = 0
      window.moved = []
      try {
        new PerformanceObserver((l) => l.getEntries().forEach((e) => { if (!e.hadRecentInput) { window.cls += e.value; window.moved.push([Math.round(e.startTime), +e.value.toFixed(3), ...e.sources.slice(0, 2).map((s) => s.node?.className || s.node?.id || s.node?.nodeName)]) } })).observe({ type: "layout-shift", buffered: true })
      } catch {}
    })
  await before?.(page)
  await page.goto(url + path, { waitUntil: wait }).catch((e) => log("GOTO", e.message.split("\n")[0]))
  await sleep(rest)
  page.done = () => ctx.close()
  return page
}
const montage = async (file, shots, columns) => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 500 } })
  await page.setContent(`<body style="margin:0;display:grid;align-content:start;align-items:start;grid-template-columns:repeat(${columns},1fr);gap:8px;background:#888">${shots.map((s) => `<img style="width:100%" src="data:image/jpeg;base64,${s.toString("base64")}">`).join("")}`)
  await page.waitForFunction(() => [...document.images].every((i) => i.complete))
  writeFileSync(`${out}/${name}-${file}.jpg`, await page.screenshot({ fullPage: true, ...jpeg }))
  await page.close()
}
const IDS = ["line", "plan", "learn", "pdf", "folder"]
const state = (page) =>
  page.evaluate(() => {
    const q = (s) => document.querySelector(s)
    return {
      line: q("#try").textContent,
      plan: q("#plan input").value,
      learn: `${[...document.querySelectorAll("#learn article")].findIndex((x) => x.classList.contains("now"))} ${q("#learn").classList.contains("asks") ? "asks" : "open"}`,
      pdf: `${q("#pdf").dataset.step} "${q("#pdf [data-text]").textContent}"`,
      folder: q("#folder").classList.contains("before") ? "before" : "after",
    }
  })
const show = async (page, i, part = 0.5) => {
  const b = page.locator(".features h3 button").nth(i)
  if (await b.count()) await b.click()
  await page.evaluate(([id, part]) => { const e = document.getElementById(id); scrollTo(0, e.getBoundingClientRect().top + scrollY - (innerHeight - e.offsetHeight) * part) }, [IDS[i], part])
}
const section = async (title, fn) => {
  if (process.env.ONLY && !process.env.ONLY.split(",").includes(title)) return
  const t = Date.now()
  console.log(`\n=== ${title}`)
  try { await Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error("too long")), 200_000))]) } catch (e) { log("FAILED", title, e.message.slice(0, 600)) }
  console.log(`--- ${title} ${Date.now() - t} ms`)
}

const SIZES = [[320, 640], [390, 844], [667, 375], [844, 390], [768, 1024], [821, 900], [1024, 768], [1280, 600], [1440, 900], [1920, 1080], [2560, 1440]]
for (const path of ["/", "/en"])
  await section(`sizes${path}`, async () => {
    const shots = []
    for (const [w, h] of SIZES) {
      const page = await open(w, h, { path })
      if (path === "/") {
        await page.screenshot({ path: `${out}/${name}-first-${w}x${h}.jpg`, ...jpeg })
      }
      const m = await page.evaluate(() => {
        const f = document.querySelector("iframe")
        const wide = (el) => [...el.querySelectorAll("*")].filter((e) => { const r = e.getBoundingClientRect(); return r.width && getComputedStyle(e).visibility !== "hidden" && (r.right > innerWidth + 1 || r.left < -1) && !e.closest("iframe, .hills, .skip, pre") }).slice(0, 4).map((e) => e.className || e.id || e.nodeName)
        const cut = [...document.querySelectorAll("a, button, h1, h2, h3, p, span, b")].filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline").slice(0, 5).map((e) => `${e.className}:${e.textContent.slice(0, 24)}`)
        return { sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, cls: +window.cls.toFixed(4), moved: window.moved.slice(0, 5), window: [f.getBoundingClientRect().width, f.getBoundingClientRect().height].map(Math.round), top: Math.round(f.getBoundingClientRect().top), letters: +(15 * f.getBoundingClientRect().width / f.offsetWidth).toFixed(1), full: !document.querySelector(".window p").hidden, wide: wide(document.body), cut }
      })
      log(path, `${w}x${h}`, m)
      if (path === "/en") { await page.done(); continue }
      for (let i = 0; i < 5; i++) {
        await show(page, i)
        await sleep(60)
        const s = await page.evaluate((id) => {
          const e = document.getElementById(id), r = e.getBoundingClientRect()
          const inner = [...e.querySelectorAll("*")].filter((x) => { const b = x.getBoundingClientRect(); return b.width && getComputedStyle(x).visibility !== "hidden" && (b.top < r.top - 1 || b.bottom > r.bottom + 1 || b.left < r.left - 1 || b.right > r.right + 1) }).slice(0, 3).map((x) => x.className || x.nodeName)
          return { scene: Math.round(r.height), part: +(Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) / r.height).toFixed(2), out: inner }
        }, IDS[i])
        const heights = new Set()
        const until = Date.now() + (i === 2 ? 5600 : i === 0 ? 4300 : 4000)
        while (Date.now() < until) { heights.add(await page.evaluate(() => document.documentElement.scrollHeight)); await sleep(80) }
        log("  ", IDS[i], s, "end", (await state(page))[IDS[i]], heights.size > 1 ? `PAGE HEIGHT ${[...heights].join(" ")}` : "")
        if ([320, 390, 667, 844, 821, 1280, 1440, 2560].includes(w)) shots.push([w, await page.screenshot(jpeg)])
      }
      await page.done()
    }
    for (const w of new Set(shots.map((s) => s[0]))) await montage(`scenes-${w}`, shots.filter((s) => s[0] === w).map((s) => s[1]), w < 500 ? 5 : 3)
  })

await section("zoom", async () => {
  // 1280x720 at 200 % and at 400 %.
  for (const [w, h, d] of [[640, 360, 2], [320, 180, 4], [640, 450, 2]]) {
    const page = await open(w, h, { deviceScaleFactor: d })
    const shots = [await page.screenshot(jpeg)]
    for (let i = 0; i < 5; i++) {
      for (const part of [0, 0.5, 1]) { await show(page, i, part); await sleep(i === 2 ? 4000 : 2600) }
      const s = await page.evaluate((id) => document.getElementById(id).offsetHeight, IDS[i])
      log("zoom", `${w}x${h}`, IDS[i], "scene", s, "most", +(h / s).toFixed(2), "end", (await state(page))[IDS[i]])
      shots.push(await page.screenshot(jpeg))
    }
    await montage(`zoom-${w}x${h}`, shots, 3)
    await page.done()
  }
})

await section("text200", async () => {
  for (const [w, h] of [[1280, 800], [390, 844]]) {
    const page = await open(w, h, { reducedMotion: "reduce" })
    await page.evaluate(() => { const all = [...document.querySelectorAll("body, body *")].map((e) => [e, parseFloat(getComputedStyle(e).fontSize)]); for (const [e, s] of all) e.style.fontSize = `${s * 2}px` })
    await sleep(500)
    log("text200", `${w}`, await page.evaluate(() => ({ sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, over: [...document.querySelectorAll("a, button, p, span, h1, h2, h3")].filter((e) => e.offsetParent && (e.scrollHeight > e.clientHeight + 3 || e.scrollWidth > e.clientWidth + 1) && getComputedStyle(e).display !== "inline").map((e) => `${e.className || e.nodeName}:${e.textContent.trim().slice(0, 18)}`).slice(0, 14) })))
    await page.screenshot({ path: `${out}/${name}-text200-${w}.jpg`, fullPage: true, ...jpeg })
    await page.done()
  }
})

await section("rewind", async () => {
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const page = await open(w, h)
    for (const i of [1, 2, 3]) {
      await show(page, i)
      await sleep(6000)
      const a = (await state(page))[IDS[i]]
      const move = (part) => page.evaluate(([id, part]) => { const e = document.getElementById(id); scrollTo(0, e.getBoundingClientRect().top + scrollY + e.offsetHeight * part) }, [IDS[i], part])
      await move(0.55)
      await sleep(400)
      const b = (await state(page))[IDS[i]]
      await move(0.2)
      await sleep(250)
      log("rewind", w, IDS[i], "finished:", a, "| 45% in view:", b, "| 80% again:", (await state(page))[IDS[i]])
      if (i === 3) await page.screenshot({ path: `${out}/${name}-rewind-${w}.jpg`, ...jpeg })
    }
    await page.done()
  }
})

await section("slow-type", async () => {
  // The scenes come seconds after the page, and somebody writes already.
  for (const kind of ["line", "plan", "learn"]) {
    const page = await open(1440, 900, { before: (p) => p.route(/scenes-.*\.js/, async (r) => { await sleep(5000); await r.continue() }), wait: "commit", rest: 1500 })
    const scroll = () => page.evaluate(() => { const e = document.querySelector("#funktionen"); scrollTo(0, e.offsetTop) })
    await scroll()
    log("before the scenes, buttons in the list", await page.locator(".features h3 button").count(), "scenes seen", await page.evaluate((ids) => ids.filter((i) => document.getElementById(i).offsetParent), IDS))
    if (kind === "line") {
      await page.locator("#try").click()
      await page.keyboard.press("ControlOrMeta+a")
      await page.keyboard.type("Rang >> Dimension des Bildes", { delay: 20 })
      const a = (await state(page)).line
      await sleep(4300)
      const b = (await state(page)).line
      await sleep(3000)
      log("slow-type", { typed: a, afterLoad: b, later: (await state(page)).line, focus: await page.evaluate(() => document.activeElement.id) })
      await page.screenshot({ path: `${out}/${name}-slow-type.jpg`, ...jpeg })
    }
    if (kind === "plan") await page.screenshot({ path: `${out}/${name}-slow-features.jpg`, ...jpeg })
    await page.done()
  }
})

await section("take", async () => {
  let page = await open(1440, 900)
  await show(page, 0)
  await sleep(1300)
  await page.locator("#try").click()
  const mid = (await state(page)).line
  await page.keyboard.press("End")
  await page.keyboard.type(" XYZ", { delay: 30 })
  await sleep(4000)
  log("click while it writes", mid, "->", (await state(page)).line)
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.press("Backspace")
  log("empty", (await state(page)).line, await page.locator("#cards").innerText(), await page.evaluate(() => getComputedStyle(document.querySelector("#cards")).opacity))
  await page.screenshot({ path: `${out}/${name}-line-empty.jpg`, ...jpeg })
  await page.keyboard.type("Ein sehr langes Wort Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichen >> ".repeat(3) + "<img src=x onerror=alert(1)> **fett** {{x}} ==y==", { delay: 1 })
  await sleep(300)
  log("long", await page.locator("#cards").innerText())
  await page.screenshot({ path: `${out}/${name}-line-long.jpg`, ...jpeg })
  await page.done()

  page = await open(1440, 900)
  await show(page, 0)
  await sleep(1300)
  await page.locator(".features h3 button").first().focus()
  await page.keyboard.press("Tab")
  log("tab into the line", await page.evaluate(() => [document.activeElement.id, getSelection().anchorOffset, getSelection().anchorNode?.nodeName]))
  await page.keyboard.type("Q", { delay: 30 })
  await sleep(3000)
  log("typed after tab", (await state(page)).line)
  await page.done()

  page = await open(1440, 900)
  await show(page, 1)
  await sleep(1500)
  const box = await page.locator("#plan input").boundingBox()
  await page.mouse.move(box.x + box.width * 0.9, box.y + 22)
  await page.mouse.down()
  const vals = []
  for (let i = 0; i < 12; i++) { await page.mouse.move(box.x + box.width * (0.9 - i * 0.06), box.y + 22); await sleep(100); vals.push((await state(page)).plan) }
  await page.mouse.up()
  await sleep(2500)
  log("drag", vals.join(" "), "later", (await state(page)).plan)
  await show(page, 2)
  await sleep(500)
  await show(page, 1)
  await sleep(2500)
  log("drag, away and back", (await state(page)).plan)
  await show(page, 2)
  await sleep(1450)
  await page.locator("#learn button:visible").first().click()
  await sleep(4000)
  log("learn: pressed while it plays", (await state(page)).learn, "focus", await page.evaluate(() => document.activeElement.textContent))
  for (let i = 0; i < 5; i++) { await page.keyboard.press("Enter"); await sleep(450); log("  enter", (await state(page)).learn, await page.evaluate(() => [document.activeElement.textContent, document.querySelector(".done span").textContent, document.querySelector(".rate").innerText.replace(/\n/g, " ")])) }
  await page.done()

  // As a reading aid does it: a click without a pointer.
  page = await open(1440, 900)
  await show(page, 2)
  await sleep(600)
  await page.evaluate(() => document.querySelector("#learn .act > .btn").click())
  await sleep(200)
  const a = (await state(page)).learn
  await sleep(5000)
  log("learn: click without pointer", a, "->", (await state(page)).learn)
  await page.done()
})

await section("fast", async () => {
  const page = await open(1440, 900)
  await show(page, 0)
  const b = page.locator(".features h3 button")
  for (let i = 0; i < 25; i++) { await b.nth((i * 2) % 5).click({ delay: 0 }); await sleep(50 + (i % 4) * 60) }
  const heights = new Set()
  for (let i = 0; i < 5; i++) {
    await b.nth(i).click()
    for (let k = 0; k < 8; k++) { heights.add(await page.evaluate(() => document.querySelector(".features").offsetHeight)); await sleep(60) }
    await sleep(6000)
    log("fast, then", IDS[i], (await state(page))[IDS[i]], "open", await page.evaluate(() => [...document.querySelectorAll("li.on")].length))
  }
  log("height of the block", [...heights].join(" "))
  await page.done()
})

await section("demo-down", async () => {
  const shots = []
  for (const [kind, act] of Object.entries({
    full: (r) => r.fulfill({ status: 503, contentType: "text/plain; charset=UTF-8", body: "Die Demo ist gerade ausgelastet." }),
    gateway: (r) => r.fulfill({ status: 502, contentType: "text/html", body: "<h1>Bad gateway</h1>" }),
    refused: (r) => r.abort("connectionrefused"),
    hangs: async (r) => { await sleep(14000); await r.abort().catch(() => {}) },
  })) {
    const page = await open(1280, 800, { before: (p) => p.route(/\/demo\/$/, act), wait: "domcontentloaded", rest: 6000, errors: false })
    log("demo", kind, await page.evaluate(() => ({ message: !document.querySelector(".window p").hidden, iframeHidden: document.querySelector("iframe").hidden, loading: document.querySelector("iframe").className, caption: getComputedStyle(document.querySelector(".caption")).display, js: document.querySelectorAll(".features h3 button").length })))
    shots.push(await page.screenshot(jpeg))
    await page.done()
  }
  await montage("demo-down", shots, 2)
})

await section("transition", async () => {
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const page = await open(w, h)
    await page.waitForTimeout(800)
    const frame = () => page.frames().find((f) => f !== page.mainFrame())
    await frame().evaluate(() => document.querySelector("a[href*='/note/'], a[href*='/courses?']").click())
    await sleep(700)
    const inside = frame().url()
    await page.locator(".caption [data-open]").click()
    await page.waitForURL("**/demo/**", { timeout: 8000 })
    await sleep(900)
    log("into", w, "window had", inside.replace(url, ""), "app has", page.url().replace(url, ""))
    await page.evaluate(() => { history.length })
    const links = page.locator("a[href*='/demo/plan'], a[href*='/demo/notes'], a[href='/demo/']")
    await page.evaluate(() => [...document.querySelectorAll("a[href]")].find((a) => /\/demo\/(plan|review|notes|note\/)/.test(a.href) && a.href !== location.href).click()).catch((e) => log("no link", e.message.slice(0, 80)))
    await sleep(500)
    const app = page.url()
    let steps = 0
    while (page.url().includes("/demo") && steps < 6) { await page.goBack({ waitUntil: "commit" }).catch((e) => log("back", e.message.slice(0, 80))); steps++; await sleep(1200) }
    log("back", w, "app was", app.replace(url, ""), "steps", steps, "now", page.url().replace(url, ""), "window", frame()?.url().replace(url, ""), await page.evaluate(() => ({ y: scrollY, coming: document.documentElement.className, loading: document.querySelector("iframe").className, hidden: document.querySelector("iframe").hidden })))
    await page.screenshot({ path: `${out}/${name}-back-${w}.jpg`, ...jpeg })
    await page.goBack({ waitUntil: "commit" }).catch(() => {})
    await sleep(700)
    log("back once more", page.url().replace(url, ""), "window", frame()?.url()?.replace(url, ""))
    await page.done()
  }
  // From far below.
  const page = await open(1440, 900)
  await page.evaluate(() => scrollTo(0, 99999))
  await sleep(300)
  const t = Date.now()
  await page.locator(".top [data-open]").click()
  await page.waitForURL("**/demo/**", { timeout: 8000 })
  log("open from the end of the page", Date.now() - t, "ms")
  await page.goBack({ waitUntil: "commit" })
  await sleep(1000)
  log("back at", await page.evaluate(() => scrollY))
  await page.done()
})

await section("theme", async () => {
  const page = await open(1440, 900, { colorScheme: "light" })
  const frame = page.frames().find((f) => f !== page.mainFrame())
  await frame.locator("body").click({ position: { x: 700, y: 20 } })
  const shots = [await page.screenshot(jpeg)]
  for (const n of [1, 2]) {
    await page.keyboard.press("Control+k")
    await sleep(300)
    await page.keyboard.type("Darstellung wechseln")
    await sleep(500)
    await page.keyboard.press("Enter")
    await sleep(900)
    log("theme", n, "app", await frame.evaluate(() => document.documentElement.dataset.theme), "page", await page.evaluate(() => [document.documentElement.dataset.theme, getComputedStyle(document.documentElement).backgroundColor, [...document.querySelectorAll("meta[name=theme-color]")].map((m) => m.content).join()]))
    shots.push(await page.screenshot(jpeg))
  }
  await page.evaluate(() => scrollTo(0, 700))
  await montage("theme", shots, 3)
  await page.done()
  const dark = await open(1440, 900, { colorScheme: "dark", reducedMotion: "reduce" })
  await dark.evaluate(() => document.querySelector("footer").scrollIntoView())
  await sleep(300)
  await dark.evaluate(() => scrollTo(0, 0))
  await dark.screenshot({ path: `${out}/${name}-dark-full.jpg`, fullPage: true, ...jpeg })
  await dark.done()
  const light = await open(1440, 900, { reducedMotion: "reduce", path: "/en" })
  await light.screenshot({ path: `${out}/${name}-en-full.jpg`, fullPage: true, ...jpeg })
  log("reduced", await state(light), await light.evaluate(() => document.getAnimations().length))
  await light.done()
})

await section("keyboard", async () => {
  const page = await open(1280, 800)
  const rows = []
  let inFrame = 0
  for (let i = 0; i < 75; i++) {
    await page.keyboard.press("Tab")
    const r = await page.evaluate(() => {
      const e = document.activeElement, r = e.getBoundingClientRect(), s = getComputedStyle(e)
      return { tag: e.nodeName, text: (e.ariaLabel || e.textContent).trim().replace(/\s+/g, " ").slice(0, 26), ring: `${s.outlineStyle} ${s.outlineWidth}`, seen: r.bottom > 0 && r.top < innerHeight && r.width > 0, under: r.top < 52 && !e.closest(".top") }
    })
    if (r.tag === "IFRAME") { inFrame++; continue }
    rows.push(r)
    if (r.text.startsWith("Demo über")) await page.screenshot({ path: `${out}/${name}-skip.jpg`, ...jpeg })
    if (r.tag === "BODY" && rows.length > 10) break
  }
  log("stops in the window", inFrame)
  for (const r of rows) log("  ", r)
  await page.done()
  const p2 = await open(1280, 800)
  await p2.locator(".skip").focus()
  await p2.keyboard.press("Enter")
  await sleep(400)
  await p2.keyboard.press("Tab")
  log("skip leads to", await p2.evaluate(() => [location.hash, document.activeElement.nodeName, document.activeElement.textContent.trim().slice(0, 30), scrollY]))
  await p2.keyboard.press("Tab"); await p2.keyboard.press("Tab")
  await p2.keyboard.press("Enter"); await sleep(700)
  log("list by keyboard", await p2.evaluate(() => [document.activeElement.textContent.slice(0, 30), document.activeElement.ariaExpanded, document.querySelector("li.on h3").textContent]))
  await p2.screenshot({ path: `${out}/${name}-list-focus.jpg`, ...jpeg })
  await p2.done()
})

await section("roles", async () => {
  for (const path of ["/", "/en"]) {
    const page = await open(1280, 800, { path })
    await show(page, 2)
    await sleep(700)
    if (path === "/") log("question is shown, the answer has opacity", await page.evaluate(() => [document.querySelector("#learn").className, getComputedStyle(document.querySelector(".pile .now p")).opacity, getComputedStyle(document.querySelector(".pile .now p")).visibility]))
    if (path === "/") log("tree while the question is shown:\n" + (await page.locator("#learn").ariaSnapshot()))
    await page.locator("#learn").click({ position: { x: 5, y: 5 } })
    writeFileSync(`${out}/${name}-tree${path === "/" ? "-de" : "-en"}.txt`, await page.locator("body").ariaSnapshot())
    await page.done()
  }
})

await section("nojs", async () => {
  for (const [w, h] of [[1280, 800], [390, 844]]) {
    const page = await open(w, h, { javaScriptEnabled: false })
    await page.screenshot({ path: `${out}/${name}-nojs-${w}.jpg`, fullPage: true, ...jpeg })
    await page.done()
  }
})

await section("background", async () => {
  const page = await open(1440, 900)
  await show(page, 2)
  await sleep(800)
  await page.evaluate(() => { Object.defineProperty(document, "hidden", { value: true, configurable: true }); document.dispatchEvent(new Event("visibilitychange")) })
  const other = await page.context().newPage()
  await other.goto("about:blank")
  await other.bringToFront()
  await sleep(6000)
  await page.bringToFront()
  await sleep(500)
  log("after 6 s behind another tab", await state(page))
  await page.done()
})

await section("slow", async () => {
  // 300 kbit per file, with the pictures last.
  const page = await open(1280, 800, { wait: "commit", rest: 0, before: (p) => p.route("**/*", async (r) => { const u = r.request().url(); await sleep(/webp/.test(u) ? 4000 : /demo\//.test(u) ? 2500 : /css|head/.test(u) ? 700 : /js/.test(u) ? 1800 : 300); await r.continue().catch(() => {}) }) })
  const shots = []
  for (let i = 0; i < 12; i++) { shots.push(await page.screenshot({ ...jpeg, timeout: 5000 }).catch(() => null)); await sleep(700) }
  await montage("slow", shots.filter(Boolean), 4)
  log("slow", await page.evaluate(() => [window.cls, window.moved]))
  await page.done()
})

await section("low", async () => {
  // A phone on its side with the bars of the browser, and a low window.
  for (const [w, h] of [[844, 340], [667, 331], [568, 320], [1280, 340]]) {
    const page = await open(w, h, w > 1000 ? { phone: false } : {})
    const shots = []
    for (let i = 0; i < 5; i++) {
      for (const part of [0, 0.5, 1]) { await show(page, i, part); await sleep(i === 2 ? 3500 : 2400) }
      const s = await page.evaluate((id) => document.getElementById(id).offsetHeight, IDS[i])
      log("low", `${w}x${h}`, IDS[i], "scene", s, "most", +(h / s).toFixed(2), "end", (await state(page))[IDS[i]])
      await show(page, i, 0.5)
      await sleep(200)
      shots.push(await page.screenshot(jpeg))
    }
    await montage(`low-${w}x${h}`, shots, 3)
    await page.done()
  }
})

await section("slow-more", async () => {
  // Somebody still writes, or has moved the slider, while the scenes arrive.
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const page = await open(w, h, { before: (p) => p.route(/scenes-.*\.js/, async (r) => { await sleep(5000); await r.continue() }), wait: "commit", rest: 1500 })
    await page.evaluate(() => scrollTo(0, document.querySelector("#line").getBoundingClientRect().top + scrollY - 200))
    await page.locator("#try").click()
    await page.keyboard.press("ControlOrMeta+a")
    const text = "Rang einer Matrix >> Dimension des Bildes der linearen Abbildung"
    await page.keyboard.type(text, { delay: 110 })
    const now = (await state(page)).line
    await sleep(4000)
    log("slow-more", w, { wanted: text, right_after: now, later: (await state(page)).line })
    await page.screenshot({ path: `${out}/${name}-slow-more-${w}.jpg`, ...jpeg })
    await page.done()
  }
})

await section("bar", async () => {
  const page = await open(1440, 900)
  await page.evaluate(() => scrollTo(0, 1385))
  await sleep(500)
  log("bar", await page.evaluate(() => { const s = getComputedStyle(document.querySelector(".top")); return [s.backdropFilter, s.webkitBackdropFilter, s.backgroundColor, CSS.supports("animation-timeline: scroll()")] }))
  await page.screenshot({ path: `${out}/${name}-bar.jpg`, clip: { x: 0, y: 0, width: 1440, height: 260 }, ...jpeg })
  await page.done()
})

await section("wheel", async () => {
  if (name === "x") return
  const page = await open(1440, 900)
  const frame = page.frames().find((f) => f !== page.mainFrame())
  await frame.evaluate(() => [...document.querySelectorAll("a[href*='/note/']")][0].click())
  await sleep(900)
  await page.mouse.move(800, 700)
  const at = []
  for (let i = 0; i < 14; i++) { await page.mouse.wheel(0, 120); await sleep(160); at.push(`${await page.evaluate(() => Math.round(scrollY))}/${await frame.evaluate(() => Math.round(document.querySelector(".view")?.scrollTop ?? -1))}`) }
  log("wheel, page/app", at.join(" "))
  await page.done()
})

await section("turn", async () => {
  const page = await open(390, 844)
  await show(page, 1)
  await sleep(4000)
  await page.setViewportSize({ width: 844, height: 390 })
  await sleep(900)
  const m = () => page.evaluate(() => ({ buttons: document.querySelectorAll(".features h3 button").length, seen: ["line", "plan", "learn", "pdf", "folder"].filter((i) => document.getElementById(i).offsetParent), vw: document.documentElement.style.getPropertyValue("--vw"), sideways: document.documentElement.scrollWidth - innerWidth }))
  log("turn to the side", await m())
  await page.setViewportSize({ width: 390, height: 844 })
  await sleep(900)
  log("turn back", await m())
  await page.done()
})

await section("anchor", async () => {
  for (const [w, h] of [[390, 844], [1440, 900]])
    for (const id of ["installieren", "funktionen"]) {
      const page = await open(w, h, { path: `/#${id}`, rest: 2500 })
      log("anchor", w, id, await page.evaluate((id) => Math.round(document.getElementById(id).getBoundingClientRect().top), id))
      await page.done()
    }
})

if (name === "chromium") {
  await section("touch", async () => {
    // A finger scrolls the page and begins on a scene.
    for (const [i, finger] of [[0, true], [1, true], [2, true], [0, false], [1, false], [2, false]]) {
      const page = await open(390, 844)
      const cdp = await page.context().newCDPSession(page)
      await page.evaluate((id) => { const e = document.getElementById(id); scrollTo(0, e.getBoundingClientRect().top + scrollY - 400) }, IDS[i])
      await sleep(400)
      // The control: the finger is on the heading above the scene.
      await cdp.send("Input.synthesizeScrollGesture", { x: 200, y: finger ? 600 : 300, yDistance: -250, gestureSourceType: "touch", speed: 900 })
      const a = (await state(page))[IDS[i]]
      await sleep(6500)
      log("touch", finger ? "on the scene" : "above it", IDS[i], "after the finger", a, "7 s later", (await state(page))[IDS[i]], "in view", await page.evaluate((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [r.top, r.bottom] }, IDS[i]))
      await page.screenshot({ path: `${out}/${name}-touch-${finger}-${IDS[i]}.jpg`, ...jpeg })
      await page.done()
    }
  })
  await section("cpu", async () => {
    const page = await open(390, 844, { wait: "commit", rest: 0, before: async (p) => { const c = await p.context().newCDPSession(p); await c.send("Emulation.setCPUThrottlingRate", { rate: 4 }); await p.addInitScript(() => { window.long = []; new PerformanceObserver((l) => l.getEntries().forEach((e) => window.long.push([Math.round(e.startTime), Math.round(e.duration)]))).observe({ type: "longtask", buffered: true }) }) } })
    await sleep(6000)
    log("cpu 4x: long tasks at the start", await page.evaluate(() => window.long.splice(0)))
    await show(page, 1)
    await sleep(4500)
    log("cpu 4x: plan", await page.evaluate(() => window.long.splice(0)))
    await page.done()
  })
  await section("print", async () => {
    for (const scheme of ["light", "dark"]) {
      const page = await open(1280, 800, { colorScheme: scheme })
      await page.pdf({ path: `${out}/${name}-print-${scheme}.pdf`, format: "A4", printBackground: scheme === "dark" })
      await page.done()
    }
  })
  await section("forced", async () => {
    const page = await open(1280, 800, { forcedColors: "active", reducedMotion: "reduce" })
    const shots = []
    for (let i = 0; i < 3; i++) { await show(page, i); await sleep(500); shots.push(await page.screenshot(jpeg)) }
    await montage("forced", shots, 3)
    await page.done()
  })
  await section("headers", async () => {
    const page = await open(1280, 800)
    const files = await page.evaluate(() => performance.getEntriesByType("resource").map((e) => e.name))
    for (const f of [...new Set(files), url + "/", url + "/en", url + "/datenschutz", url + "/head.js", url + "/og.png", url + "/assets/hills-gone.webp", url + "/gone.webp"]) {
      const r = await fetch(f)
      log(r.status, f.replace(url, ""), r.headers.get("content-type"), "|", r.headers.get("cache-control"), "|", r.headers.get("vary"), "|", (await r.arrayBuffer()).byteLength)
    }
    await page.done()
  })
}
await browser.close()
