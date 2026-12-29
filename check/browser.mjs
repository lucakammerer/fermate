// BROWSER=<engine> node check/browser.mjs <ref> <answers|titles|demo>. Says what happens and never fails.
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import playwright from "playwright-core"

const [ref, part] = process.argv.slice(2)
const engine = process.env.BROWSER
const say = (text) => console.log(`RESULT ${engine} ${ref} ${text}`)
const browser = await playwright[engine].launch()
const until = async (ok, ms = 6000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await ok()) return true
  return false
}
const listen = (server, port) => new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server.address().port)))
const free = async () => {
  const s = createServer()
  const port = await listen(s, 0)
  await new Promise((r) => s.close(r))
  return port
}

/** A server behind a proxy that can be slow, swallow everything or be gone, with a vault that can be swapped. */
async function setup(env = {}) {
  const net = { lag: 0, hole: false, upstream: 0 }
  const open = new Set()
  const proxy = createServer((client) => {
    const up = connect(net.upstream, "127.0.0.1")
    let dead = false
    client.on("data", (data) => (dead ||= net.hole) || setTimeout(() => up.write(data), net.lag))
    up.pipe(client)
    for (const [from, to] of [[client, up], [up, client]]) {
      open.add(from)
      from.on("error", () => {}).on("close", () => (open.delete(from), to.destroy()))
    }
  })
  const port = await listen(proxy, 0)
  const start = async (vault) => {
    const at = await free()
    const server = spawn(process.execPath, ["packages/cli/dist/fermate.js", "serve", "--port", String(at)], { env: { ...process.env, ...(vault && { FERMATE_VAULT: vault }), FERMATE_WEB_DIR: "apps/web/dist", ...env }, stdio: ["ignore", "ignore", "inherit"] })
    while (!(await fetch(`http://127.0.0.1:${at}/api/health`).catch(() => null))) await sleep(50)
    net.upstream = at
    return { direct: `http://127.0.0.1:${at}`, stop: () => new Promise((r) => server.once("exit", r).kill()) }
  }
  const cut = () => {
    for (const c of open) c.destroy()
  }
  return { net, start, cut, base: `http://127.0.0.1:${port}`, down: () => (proxy.close(), cut()), up: () => listen(proxy, port) }
}
const newVault = (notes) => {
  const vault = mkdtempSync(join(tmpdir(), "check-"))
  for (const [path, text] of Object.entries(notes)) writeFileSync(join(vault, path), text)
  return vault
}
const entries = (vault) => {
  const log = join(vault, ".fermate/reviews.jsonl")
  const all = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []
  const undone = new Set(all.map((e) => e.undo).filter(Boolean))
  return all.filter((e) => !e.undo && !undone.has(e.id)).map((e) => e.rating)
}
const questions = Array.from({ length: 4 }, (_, i) => `- question ${i} >> answer ${i}\n`).join("")
const close = (tab) => Promise.all([tab.waitForEvent("close"), tab.close({ runBeforeUnload: true })])
const shelf = (tab) => tab.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("fermate.answers.")).map((k) => localStorage.getItem(k)))
const guarded = async (name, job) => {
  try {
    await job()
  } catch (e) {
    say(`${name}: BROKE ${String(e.message).split("\n")[0]}`)
  }
}
const contextWith = async (options = {}) => {
  const context = await browser.newContext({ locale: "en-US", ...options })
  const errors = []
  const page = async (url) => {
    const tab = await context.newPage()
    tab.on("pageerror", (e) => errors.push(e.message))
    await tab.goto(url, { waitUntil: "load" })
    return tab
  }
  return { context, errors, page }
}
const give = async (tab, i, key) => {
  await tab.locator("main .sheet:not([inert]) h1", { hasText: `question ${i}` }).waitFor({ timeout: 8000 })
  await tab.keyboard.press("Space")
  await tab.locator("main .sheet:not([inert]) .ans").waitFor({ timeout: 8000 })
  await tab.keyboard.press(key)
}

const answers = {
  async "undone on its way, then closed"() {
    for (const way of ["slow", "hole"]) {
      const at = await setup()
      const vault = newVault({ "Cards.md": questions, "Other.md": "- o\n" })
      const server = await at.start(vault)
      const { context, page } = await contextWith()
      const tab = await page(`${at.base}/review?path=Cards.md`)
      await tab.waitForTimeout(500)
      if (way === "slow") at.net.lag = 1500
      else at.net.hole = true
      await give(tab, 0, "1")
      await sleep(100)
      await tab.keyboard.press("u")
      await sleep(200)
      await close(tab)
      await sleep(2500)
      const atOnce = entries(vault).length
      at.net.lag = 0
      at.net.hole = false
      await page(`${at.base}/note/Other.md`)
      await sleep(3000)
      say(`an answer undone while the connection is a ${way}, then the tab closed: counted ${atOnce} at once, ${entries(vault).length} after the next visit (0 is right)`)
      await context.close()
      await server.stop()
    }
  },
  async "left without a connection, and the page stays open"() {
    const at = await setup()
    const vault = newVault({ "Cards.md": questions, "Other.md": "- o\n" })
    const server = await at.start(vault)
    const { context, page } = await contextWith()
    const tab = await page(`${at.base}/review?path=Cards.md`)
    await tab.waitForTimeout(500)
    at.down()
    await give(tab, 0, "3")
    await sleep(300)
    const alert = await tab.locator(".act [role=alert]").innerText().catch(() => "")
    await tab.keyboard.press("Escape")
    await sleep(300)
    await at.up()
    await sleep(12_000)
    const open = entries(vault).length
    const second = await page(`${at.base}/note/Other.md`)
    await sleep(2500)
    const other = entries(vault).length
    await close(tab)
    await sleep(3000)
    const afterClose = entries(vault).length
    await second.reload()
    await sleep(2500)
    say(`no connection, "${alert}", then back for 12 s in the same tab: counted ${open}, after a second tab ${other}, after closing the first ${afterClose}, after a reload ${entries(vault).length}`)
    await context.close()
    await server.stop()
  },
  async "another vault at the same address"() {
    for (const twin of [false, true]) {
      const at = await setup()
      const a = newVault({ "Cards.md": questions, "Other.md": "- o\n" })
      const b = newVault({ [twin ? "Cards.md" : "Else.md"]: questions, "Other.md": "- o\n" })
      let server = await at.start(a)
      const { context, page } = await contextWith()
      const tab = await page(`${at.base}/review?path=Cards.md`)
      await tab.waitForTimeout(500)
      at.net.hole = true
      await give(tab, 0, "3")
      await sleep(100)
      await close(tab)
      await server.stop()
      at.net.hole = false
      at.cut()
      server = await at.start(b)
      const other = await page(`${at.base}/note/Other.md`)
      await sleep(3000)
      const inB = entries(b).length
      const left = (await shelf(other)).length
      await close(other)
      await server.stop()
      server = await at.start(a)
      await page(`${at.base}/note/Other.md`)
      await sleep(3000)
      say(`answer for vault A, then vault B ${twin ? "with a note of the same name and text" : "with other notes"} at the same address, then A again: counted in B ${inB}, left in the browser ${left}, in A ${entries(a).length}`)
      await context.close()
      await server.stop()
    }
  },
  async "graded elsewhere in between"() {
    const at = await setup()
    const vault = newVault({ "Cards.md": questions.replaceAll("\n", " ^g-aaaaaa\n").split("\n").slice(0, 4).map((l, i) => l.replace("aaaaaa", `aaaaa${i}`)).join("\n") + "\n", "Other.md": "- o\n" })
    const server = await at.start(vault)
    const { context, page, errors } = await contextWith()
    const tab = await page(`${at.base}/review?path=Cards.md`)
    await tab.waitForTimeout(500)
    at.net.hole = true
    await give(tab, 0, "3")
    await give(tab, 1, "4")
    await sleep(100)
    await close(tab)
    const grade = (body) => fetch(`${server.direct}/api/grade`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    await grade({ key: "g-aaaaa0:f", rating: 1, id: "elsewhere1" })
    await grade({ key: "g-aaaaa0:f", rating: 2, id: "elsewhere2" })
    at.net.hole = false
    const next = await page(`${at.base}/note/Other.md`)
    await sleep(3000)
    say(`first card graded 1 and 2 elsewhere, both kept answers sent then: log ${entries(vault)} (1,2,4 is right), left in the browser ${(await shelf(next)).length}, errors ${JSON.stringify(errors)}`)
    await context.close()
    await server.stop()
  },
  async "broken, full and locked storage"() {
    const at = await setup()
    const vault = newVault({ "Cards.md": questions, "Other.md": "- o\n" })
    const server = await at.start(vault)
    for (const kind of ["broken", "null", "full", "locked"]) {
      const { context, page, errors } = await contextWith()
      const before = entries(vault).length
      if (kind === "locked") await context.addInitScript(() => Object.defineProperty(window, "localStorage", { get: () => { throw new DOMException("The operation is insecure.", "SecurityError") } }))
      else {
        const tab = await page(`${at.base}/note/Other.md`)
        await tab.evaluate(([kind, key]) => {
          if (kind === "full") {
            for (let size = 1_000_000; size >= 1; size = Math.floor(size / 2)) for (let i = 0; i < 20; i++) try { localStorage.setItem(`fill${size}.${i}`, "x".repeat(size)) } catch { break }
            return
          }
          localStorage.setItem("fermate.answers.aaa", kind === "broken" ? "[{" : "null")
          localStorage.setItem("fermate.answers.bbb", JSON.stringify([{ id: `kept-${key}`, key: "none", reps: 0, rating: 3, from: 1, to: 2 }]))
        }, [kind, before])
        await tab.close()
      }
      const tab = await page(`${at.base}/review?path=Cards.md`)
      await sleep(2000)
      const works = await tab.locator("main .sheet:not([inert]) h1").innerText().catch(() => "nothing on the screen")
      if (kind === "full") {
        await tab.keyboard.press("Space")
        await sleep(200)
        await tab.keyboard.press("3")
        await sleep(1000)
      }
      const left = await tab.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("fermate.answers."))).catch(() => "locked")
      say(`storage ${kind}: shows "${works}", left ${JSON.stringify(left)}, counted ${entries(vault).length - before}, errors ${JSON.stringify([...new Set(errors)])}`)
      await context.close()
    }
    await server.stop()
  },
  async "two tabs"() {
    const at = await setup()
    const vault = newVault({ "Cards.md": questions, "Other.md": "- o\n" })
    const server = await at.start(vault)
    const { context, page, errors } = await contextWith()
    const [a, b] = [await page(`${at.base}/review?path=Cards.md`), await page(`${at.base}/review?path=Cards.md`)]
    await sleep(500)
    at.net.hole = true
    await give(a, 0, "3")
    await give(b, 0, "1")
    await sleep(100)
    await Promise.all([close(a), close(b)])
    at.net.hole = false
    await Promise.all([1, 2, 3].map(() => page(`${at.base}/note/Other.md`)))
    await sleep(3500)
    const cards = await (await fetch(`${server.direct}/api/cards?path=Cards.md`)).json()
    say(`the same card answered in two tabs without an answer, then three new tabs at once: log ${entries(vault)}, reviews of the card ${cards.map((c) => c.reps)}, errors ${JSON.stringify(errors)}`)
    await context.close()
    await server.stop()
  },
}

answers["the whole browser is closed"] = async () => {
  for (const undone of [false, true]) {
    const at = await setup()
    const vault = newVault({ "Cards.md": questions, "Other.md": "- o\n" })
    const server = await at.start(vault)
    const profile = mkdtempSync(join(tmpdir(), "profile-"))
    const start = () => playwright[engine].launchPersistentContext(profile, { locale: "en-US" })
    let context = await start()
    let tab = await context.newPage()
    await tab.goto(`${at.base}/review?path=Cards.md`)
    await tab.waitForTimeout(800)
    at.net.lag = 1500
    await give(tab, 0, "1")
    await sleep(100)
    if (undone) await tab.keyboard.press("u")
    await sleep(200)
    await context.close()
    await sleep(2500)
    const atOnce = entries(vault).length
    at.net.lag = 0
    context = await start()
    tab = await context.newPage()
    await tab.goto(`${at.base}/note/Other.md`)
    await sleep(3000)
    say(`an answer${undone ? " that was undone" : ""}, slow server, the whole browser closed: counted ${atOnce} at once, ${entries(vault).length} after the next start (${undone ? 0 : 1} is right)`)
    await context.close()
    await server.stop()
  }
}

const files = (vault) => readdirSync(vault).filter((p) => p.endsWith(".md")).sort().join(" | ")
const retype = async (tab, text) => {
  const line = tab.locator("h1.title [role=textbox]").first()
  await line.click()
  await tab.keyboard.press("ControlOrMeta+A")
  await tab.keyboard.type(text)
}
const titles = {
  async "every way to leave"() {
    const link = (tab) => tab.locator('aside.side a[title="Other.md"]').click()
    const enter = (tab) => tab.keyboard.press("Enter")
    const ways = {
      "closed at once": async (tab) => close(tab),
      "reloaded at once": async (tab) => tab.reload(),
      "link, closed at once": async (tab) => (await link(tab), close(tab)),
      "link, closed after 150 ms": async (tab) => (await link(tab), await sleep(150), close(tab)),
      "today, closed at once": async (tab) => (await tab.locator("aside.side a").first().click(), close(tab)),
      "enter, reloaded at once": async (tab) => (await enter(tab), tab.reload()),
      "enter, reloaded after 700 ms": async (tab) => (await enter(tab), await sleep(700), tab.reload()),
      "typed twice, closed": async (tab) => {
        await enter(tab)
        await retype(tab, "Third name")
        await enter(tab)
        return close(tab)
      },
    }
    const some = { 0: ["link, closed at once", "today, closed at once", "enter, reloaded at once"], 400: ["enter, reloaded after 700 ms", "link, closed after 150 ms"] }
    for (let round = 0; round < 5; round++) for (const lag of [0, 400]) {
      await Promise.all(Object.entries(ways).filter(([way]) => some[lag].includes(way)).map(async ([way, leave]) => {
        await guarded(`title, ${way}, lag ${lag}`, async () => {
          const at = await setup()
          const vault = newVault({ "Old name.md": "# Old name\n\ntext\n", "Other.md": "- [[Old name]]\n" })
          const server = await at.start(vault)
          const { context, page, errors } = await contextWith()
          const tab = await page(`${at.base}/note/Old%20name.md`)
          await tab.locator("main .cm-content").waitFor()
          await sleep(1000)
          at.net.lag = lag
          await retype(tab, "New name")
          await leave(tab)
          await sleep(1500 + 3 * lag)
          const first = files(vault)
          const seen = tab.isClosed() ? "" : `, page at ${decodeURIComponent(new URL(tab.url()).pathname)} shows "${(await tab.locator("main h1").first().innerText().catch(() => "nothing")).trim()}"`
          at.net.lag = 0
          const next = await page(`${at.base}/note/Other.md`)
          await sleep(2500)
          const dialog = await next.locator("dialog[open]").innerText().catch(() => "")
          const text = readdirSync(vault).filter((p) => p.endsWith(".md") && p !== "Other.md").map((p) => readFileSync(join(vault, p), "utf8").split("\n")[0]).join(" | ")
          say(`title, ${way}, lag ${lag}: files ${first}${seen}; after the next visit ${files(vault)}, titles ${text}, link ${readFileSync(join(vault, "Other.md"), "utf8").trim()}${dialog && `, dialog ${JSON.stringify(dialog)}`}${await next.locator("text=changed on disk").count() ? ", CONFLICT" : ""}${errors.length ? `, errors ${JSON.stringify(errors)}` : ""}`)
          await context.close()
          await server.stop()
        })
      }))
    }
  },
}

const demo = {
  async "the copy is gone"() {
    const at = await setup({ FERMATE_DEMO: "1" })
    let server = await at.start()
    const { context, page, errors } = await contextWith()
    const tab = await page(`${at.base}/demo/review`)
    const asked = []
    tab.on("response", (r) => r.url().includes("/api/") && r.request().method() !== "GET" && asked.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`))
    await sleep(1500)
    const answer = async () => {
      await tab.keyboard.press("Space")
      await sleep(400)
      await tab.keyboard.press("3")
    }
    await answer()
    await sleep(1000)
    at.net.hole = true
    await answer()
    await sleep(200)
    const kept = await tab.evaluate(() => [Object.keys(sessionStorage).filter((k) => k.includes("answers")).length, Object.keys(localStorage).filter((k) => k.includes("answers")).length])
    // A new server knows none of the copies, as after 60 minutes.
    await server.stop()
    at.net.hole = false
    server = await at.start()
    at.cut()
    await sleep(35_000)
    say(`demo, the copy is gone while the page is open: kept in the session and for good ${kept}, asked ${JSON.stringify(asked)}, shows ${JSON.stringify((await tab.locator("dialog[open], .empty").first().innerText().catch(() => "")).slice(0, 120))}`)
    asked.length = 0
    let gets = 0
    tab.on("request", () => gets++)
    await tab.goto(`${at.base}/demo/review`)
    await sleep(8000)
    say(`demo, the next visit in the same tab: asked ${JSON.stringify(asked)}, ${gets} requests in 8 s, left ${await tab.evaluate(() => Object.keys(sessionStorage).filter((k) => k.includes("answers")).length)}, shows ${JSON.stringify((await tab.locator("dialog[open], .empty").first().innerText({ timeout: 500 }).catch(() => "")).slice(0, 120))}, errors ${JSON.stringify(errors)}`)
    await context.close()
    await server.stop()
  },
}

const again = ["undone on its way, then closed", "graded elsewhere in between", "two tabs", "the whole browser is closed", "every way to leave", "the copy is gone"]
await Promise.all(Object.entries({ answers, titles, demo }[part]).filter(([name]) => again.includes(name)).map(([name, job]) => guarded(name, job)))
await browser.close()
process.exit()
