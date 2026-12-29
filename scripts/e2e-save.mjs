import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { connect, createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout } from "node:timers"
import { setTimeout as sleep } from "node:timers/promises"
import playwright from "playwright-core"

// Whether text gets lost on its way to the disk, with both servers: `pnpm build`, `cargo build -p fermate-server`, then
// BROWSER=<chromium, firefox or webkit> node scripts/e2e-save.mjs [TypeScript|Rust]. CHROME_PATH names another Chromium.

const editor = "main .cm-content"
const lines = "main .cm-line"
const conflict = "text=This note changed on disk"
const keepMine = 'button:text-is("Keep mine")'
const takeTheirs = 'button:text-is("Load theirs")'
const notSaved = '.stay[role="alert"]'
const linkTo = (path) => `aside.side a[title="${path}"]`
const openBySearch = async (tab, name) => {
  await tab.keyboard.press("ControlOrMeta+k")
  await tab.keyboard.type(name)
  await tab.locator('[role="option"]', { hasText: name }).first().waitFor()
  await tab.keyboard.press("Enter")
}

const servers = {
  TypeScript: (port) => [process.execPath, "packages/cli/dist/fermate.js", "serve", "--port", String(port)],
  Rust: () => [join(process.env.CARGO_TARGET_DIR ?? "target", "debug/fermate-server")],
}
const only = process.argv[2]
const engine = process.env.BROWSER || "chromium"
// In WebKit Playwright cannot hold back a request that a service worker has seen.
const HELD = engine === "webkit" ? "block" : "allow"
const executablePath = engine === "chromium" ? process.env.CHROME_PATH : undefined
const browser = await playwright[engine].launch({ executablePath })
/** Every part is done before they are told. */
const failures = []
// Each part has a server that ends with this program.
process.setMaxListeners(0)
// What a service worker could not load is a line in the console of WebKit, which Playwright reports like an error of the page. One that nobody caught is an "Unhandled Promise Rejection" there.
const notLoaded = /^(FetchEvent\.respondWith received an error: TypeError: Load failed|Cannot load http: \S+\/assets\/\S+)$/
const keepErrors = (tab, name) =>
  tab.on("pageerror", (e) => {
    const text = `${e.name}: ${e.message}`
    if (engine !== "webkit" || !notLoaded.test(text)) failures.push(`${name}: a page says ${text}`)
  })

const listen = (server, port) => new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server.address().port)))
let nextPort = 20_000
/** None that the system gives to somebody else until the server listens, or while it is stopped. */
const freePort = async () => {
  const port = nextPort++
  const server = createServer()
  const isFree = await new Promise((resolve) => server.once("error", () => resolve(false)).listen(port, "127.0.0.1", () => resolve(true)))
  await new Promise((resolve) => server.close(resolve))
  return isFree ? port : freePort()
}
const until = async (ok, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await ok()) return true
  return false
}

const type = async (tab, text) => {
  await tab.locator(editor).click()
  await tab.keyboard.press("ControlOrMeta+End")
  await tab.keyboard.type(text)
}
const close = (tab) => Promise.all([tab.waitForEvent("close"), tab.close({ runBeforeUnload: true })])
const shown = async (tab) => (await tab.locator(lines).allInnerTexts()).join("\n").trim()
const conflicts = (tab) => tab.locator(conflict).count()

/** A vault with its own server behind a connection that can be slow or gone. */
async function setUp(name, command, serviceWorkers = "allow") {
  const vault = mkdtempSync(join(tmpdir(), "fermate-e2e-"))
  const read = (path) => readFileSync(join(vault, path), "utf8")
  const write = async (path, text) => {
    writeFileSync(join(vault, path), text)
    // The server has seen it, and an open page got its event.
    await sleep(500)
  }
  await write("Other.md", "- other\n")

  const target = await freePort()
  const [bin, ...args] = command(target)
  let server
  process.once("exit", () => server.kill())
  const startServer = async () => {
    server = spawn(bin, args, { env: { ...process.env, FERMATE_VAULT: vault, FERMATE_WEB_DIR: "apps/web/dist", PORT: String(target) }, stdio: ["ignore", "ignore", "inherit"] })
    while (!(await fetch(`http://127.0.0.1:${target}/api/health`).catch(() => null))) await sleep(50)
  }
  const stopServer = () => new Promise((resolve) => server.once("exit", resolve).kill())

  // Like many proxies this one is a little slow and gives up a request when the browser does. Without it, the server is gone.
  const connections = new Set()
  const net = { lag: 100, refuses: () => false }
  const proxy = createServer((client) => {
    const upstream = connect(target, "127.0.0.1")
    client.on("data", (data) => (net.refuses(data) ? client.destroy() : setTimeout(() => upstream.write(data), net.lag)))
    upstream.pipe(client)
    for (const [from, to] of [[client, upstream], [upstream, client]]) {
      connections.add(from)
      from.on("error", () => {}).on("close", () => (connections.delete(from), to.destroy()))
    }
  })
  const port = await listen(proxy, await freePort())
  const connectAgain = () => listen(proxy, port)
  const disconnect = () => {
    proxy.close()
    for (const c of connections) c.destroy()
  }

  await startServer()
  const visitor = await browser.newContext({ locale: "en-US", serviceWorkers })
  const urlOf = (path) => `http://127.0.0.1:${port}/note/${encodeURIComponent(path)}`
  const open = async (url, prepare) => {
    const tab = await visitor.newPage()
    const t0 = Date.now()
    tab.log = []
    tab.note = (x) => tab.log.push(`${Date.now() - t0} ${x}`)
    tab.on("request", (r) => /api|sw\.js/.test(r.url()) && tab.note(`> ${r.method()} ${r.url().slice(22)} ${(r.postData() ?? "").slice(0, 160)}`))
    tab.on("response", async (r) => {
      if (!/api|sw\.js/.test(r.url())) return
      tab.note(`< ${r.status()} ${r.url().slice(22)} sw ${r.fromServiceWorker()}`)
      if (r.url().endsWith("/api/files")) tab.note(`  files ${(await r.json().catch(() => [])).map((f) => f.path)}`)
    })
    tab.on("requestfailed", (r) => tab.note(`x ${r.url().slice(22)} ${r.failure()?.errorText}`))
    tab.on("close", () => tab.note("closed"))
    tab.dump = async (what) => {
      console.log(`DIAG ${what}; on disk ${JSON.stringify(readdirSync(vault).map((f) => (f.endsWith(".md") ? [f, read(f)] : f)))}`)
      console.log(`DIAG server ${JSON.stringify((await fetch(`http://127.0.0.1:${target}/api/files`).then((r) => r.json()).catch((e) => [{ path: e.message }])).map((f) => f.path))}`)
      for (const line of tab.log) console.log(`DIAG ${line}`)
    }
    await prepare?.(tab)
    keepErrors(tab, name)
    // Once its events connect, a page saves at once what is typed by then, and the rest after that.
    await tab.goto(url, { waitUntil: "networkidle" })
    return tab
  }
  const visit = async (path, prepare) => {
    const tab = await open(urlOf(path), prepare)
    await tab.waitForSelector(editor)
    return tab
  }
  const noted = async (path, text = "- a\n") => (await write(path, text), path)
  const end = async () => {
    await visitor.close()
    disconnect()
    await stopServer()
    rmSync(vault, { recursive: true, force: true })
  }
  return { vault, port, target, net, read, write, noted, urlOf, open, visit, startServer, stopServer, connectAgain, disconnect, end }
}

for (const [name, command] of Object.entries(servers).filter(([n]) => !only || n === only)) {
  const check = (ok, msg) => {
    if (!ok) throw new Error(msg)
    console.log(`ok   ${name}: ${msg}`)
  }
  const running = []
  const start = async (serviceWorkers) => {
    const it = await setUp(name, command, serviceWorkers)
    running.push(it)
    return it
  }
  const parts = {
    async "answers of a browser that is closed"() {
      const { vault, port, net, read, noted, urlOf } = await start()
      const path = await noted("Cards.md", [0, 1, 2, 3].map((i) => `- question ${i} >> answer ${i}\n`).join(""))
      const log = join(vault, ".fermate/reviews.jsonl")
      const ratings = () => {
        // The server may be in the middle of the last line.
        const entries = existsSync(log) ? read(".fermate/reviews.jsonl").split("\n").slice(0, -1).map((line) => JSON.parse(line)) : []
        return entries.filter((e) => e.rating && !entries.some(({ undo }) => undo === e.id)).map((e) => e.rating)
      }
      const profile = mkdtempSync(join(tmpdir(), "fermate-profile-"))
      const startBrowser = async () => {
        const context = await playwright[engine].launchPersistentContext(profile, { executablePath, locale: "en-US" })
        const tab = await context.newPage()
        keepErrors(tab, name)
        return tab
      }
      let tab = await startBrowser()
      await tab.goto(urlOf("Other.md"))
      // From then on every request of the app goes through the service worker.
      await tab.waitForFunction(() => window.navigator.serviceWorker.controller)
      await tab.goto(`http://127.0.0.1:${port}/review?path=${path}`)
      net.lag = 1500
      for (const [i, key] of ["3", "1", "4", "2"].entries()) {
        await tab.locator("main .sheet:not([inert]) h1", { hasText: `question ${i}` }).waitFor()
        await tab.keyboard.press("Space")
        await tab.locator("main .sheet:not([inert]) .ans").waitFor()
        await tab.keyboard.press(key)
      }
      await tab.keyboard.press("u")
      await tab.context().close()
      const arrived = ratings().length
      net.lag = 100
      tab = await startBrowser()
      await tab.goto(urlOf("Other.md"))
      await until(() => ratings().length >= 3, 5000)
      await sleep(1500)
      check(ratings().sort().join() === "1,3,4", `three answers count once each, and one that was taken back does not, also if the browser is closed while the server is slow (${arrived} at once, then ${ratings()})`)
      await tab.context().close()
      rmSync(profile, { recursive: true, force: true })
    },
    async "the last key before a note is left"() {
      const { read, noted, urlOf, visit } = await start()
      const ways = {
        "closing the tab": close,
        "a reload": (tab) => tab.reload(),
        "another address": (tab) => tab.goto(urlOf("Other.md")),
        "a link": (tab) => tab.locator(linkTo("Other.md")).click(),
        "the search": (tab) => openBySearch(tab, "Other"),
        "the way back": (tab) => tab.goBack(),
      }
      for (const [way, leave] of Object.entries(ways)) {
        const path = await noted(`Left by ${way}.md`)
        const tab = await visit("Other.md")
        await tab.locator(linkTo(path)).click()
        await tab.locator(lines, { hasText: /^a$/ }).waitFor()
        await type(tab, "- mine")
        await leave(tab)
        check(await until(() => read(path) === "- a\n- mine"), `the last key before ${way} is saved`)
        if (!tab.isClosed()) await tab.close()
        const again = await visit(path)
        check((await shown(again)) === "a\nmine" && !(await conflicts(again)), "and there when the note is opened again")
        await again.close()
      }
    },
    async "text typed without a server"() {
      const { read, noted, visit, connectAgain, disconnect } = await start()
      for (const closed of [false, true]) {
        const path = await noted(`Gone ${closed}.md`)
        let tab = await visit(path)
        disconnect()
        await type(tab, "- mine")
        if (closed) await close(tab)
        else {
          await tab.locator(linkTo("Other.md")).click()
          await tab.locator(notSaved, { hasText: "Gone" }).waitFor()
        }
        await sleep(1500)
        await connectAgain()
        if (closed) tab = await visit("Other.md")
        check(await until(() => read(path) === "- a\n- mine"), `what was typed without a server is saved when it is back${closed ? ", also if the tab was closed" : ""}`)
        check(await until(async () => !(await tab.locator(notSaved).count())), "and nothing says any more that it is not saved")
        await tab.close()
      }
    },
    async "a newer note"() {
      const { read, write, noted, visit, connectAgain, disconnect } = await start()
      for (const closed of [false, true]) {
        for (const mine of [true, false]) {
          const path = await noted(`Changed ${closed} ${mine}.md`)
          let tab = await visit(path)
          disconnect()
          await type(tab, "- mine")
          if (closed) await close(tab)
          await write(path, "- a\n- theirs\n")
          await connectAgain()
          if (closed) tab = await visit(path)
          await tab.locator(conflict).waitFor()
          check(read(path) === "- a\n- theirs\n" && (await shown(tab)) === "a\nmine", `a newer note is not overwritten${closed ? " after the tab was closed" : ""}, and what was typed stays there`)
          await tab.locator(mine ? keepMine : takeTheirs).click()
          const [text, seen] = mine ? ["- a\n- mine", "a\nmine"] : ["- a\n- theirs\n", "a\ntheirs"]
          check((await until(() => read(path) === text)) && (await until(async () => (await shown(tab)) === seen)) && !(await conflicts(tab)), mine ? "until the user keeps it" : "until the user takes the other one")
          await tab.close()
        }
      }
    },
    async "a save whose answer gets lost"() {
      const { vault, read, noted, visit } = await start(HELD)
      const path = await noted("Lost answer.md")
      const tab = await visit(path)
      await tab.route("**/api/file", async (route) => {
        await route.fetch()
        if (read(path) !== "- a\n- mine") await tab.dump("answer lost")
        check(read(path) === "- a\n- mine", "a save arrives whose answer gets lost")
        writeFileSync(join(vault, path), "- a\n")
        await route.abort()
      }, { times: 1 })
      await type(tab, "- mine")
      await tab.locator(lines, { hasText: "mine" }).waitFor({ state: "detached" })
      await sleep(1000)
      check(!(await conflicts(tab)) && read(path) === "- a\n", "and is not made again when another program takes it back")
      await type(tab, "- mine")
      check(await until(() => read(path) === "- a\n- mine"), "but the same text can be typed again")
      await tab.close()
    },
    async "another program after a save"() {
      const { target, read, write, noted, visit, startServer, stopServer } = await start(HELD)
      for (const [change, theirs] of [["adds a line", "- a\n- mine\n- theirs\n"], ["takes out what was typed", "- a\n"]]) {
        for (const arrives of [true, false]) {
          const path = await noted(`Program ${change} ${arrives}.md`)
          let tab = await visit(path)
          if (!arrives) await tab.route("**/api/file", (route) => route.abort())
          await type(tab, "- mine")
          await close(tab)
          if (arrives && !(await until(() => read(path) === "- a\n- mine"))) await tab.dump("tab closed")
          if (arrives) check(await until(() => read(path) === "- a\n- mine"), "a save arrives whose tab closes before the answer")
          // The note is on the disk a moment before the server remembers the save.
          await fetch(`http://127.0.0.1:${target}/api/files`)
          const now = arrives ? theirs : "- theirs\n"
          await write(path, now)
          await stopServer()
          await startServer()
          tab = await visit(path)
          await sleep(1000)
          const seen = await shown(tab)
          if (arrives) check(!(await conflicts(tab)) && seen === now.replaceAll("- ", "").trim() && read(path) === now, `and is not made again after another program ${change} and the server starts again`)
          else check((await conflicts(tab)) === 1 && seen === "a\nmine" && read(path) === now, "what did not arrive is offered after the server starts again")
          await tab.close()
        }
      }
    },
    async "a file that comes after its page"() {
      const { vault, read, urlOf, open } = await start(HELD)
      const pdf = readFileSync("demo-vault/Rechnerarchitektur/Caches in a Nutshell.pdf")
      for (const pane of ["main", "[data-pane=side]"]) {
        for (const [kind, words, view] of [["md", "This note does not exist", ".cm-content"], ["pdf", "This PDF cannot be opened", ".textLayer"]]) {
          for (const meanwhile of [false, true]) {
            const path = `Late ${pane === "main"} ${meanwhile}.${kind}`
            const come = () => writeFileSync(join(vault, path), kind === "md" ? "- a\n" : pdf)
            const url = pane === "main" ? urlOf(path).replace("/note/", kind === "md" ? "/note/" : "/pdf/") : `${urlOf("Other.md")}?side=${encodeURIComponent(path)}`
            const tab = await open(url, (tab) =>
              meanwhile &&
              tab.route(({ pathname, searchParams }) => /^\/api\/(file|raw)$/.test(pathname) && searchParams.get("path") === path, async (route) => {
                come()
                // By then the page has its event.
                tab.note("file written")
                await tab.locator(linkTo(path)).waitFor({ timeout: 10_000 }).catch(() => tab.dump(`no link to ${path}`))
                await route.fulfill({ status: 404, json: { error: "Not found" } })
              }, { times: 1 }),
            )
            const gone = tab.locator(pane, { hasText: words })
            if (!meanwhile) {
              await gone.waitFor()
              come()
            }
            const what = `a ${kind === "md" ? "note" : "PDF"}${pane === "main" ? "" : " beside another one"}`
            check(await until(() => tab.locator(`${pane} ${view}`).count(), 5000), `${what} is shown when its file comes ${meanwhile ? "while the page asks for it" : "after the page"}`)
            if (kind === "md") {
              const text = async () => (await tab.locator(`${pane} .cm-line`).allInnerTexts()).join("\n").trim()
              await tab.locator(`${pane} .cm-content`).click()
              await tab.keyboard.press("ControlOrMeta+End")
              await tab.keyboard.type("- mine")
              check((await until(() => read(path) === "- a\n- mine")) && (await text()) === "a\nmine", "and what is typed then is saved and stays there")
              rmSync(join(vault, path))
              await gone.waitFor()
              writeFileSync(join(vault, path), "- b\n")
              check(await until(async () => (await text()) === "b", 5000), `${what} is shown again when its file comes back`)
            }
            await tab.close()
          }
        }
      }
    },
    async "a title on a slow connection"() {
      const { vault, net, noted, visit } = await start()
      const ways = {
        "a reload": async (tab) => (await sleep(700), tab.reload()),
        "a link and closing the tab": async (tab) => (await tab.locator(linkTo("Other.md")).click(), await sleep(150), close(tab)),
      }
      for (const [way, leave] of Object.entries(ways)) {
        const tab = await visit(await noted(`Old ${way}.md`, `# Old ${way}\n`))
        net.lag = 400
        await tab.locator("main .title [contenteditable]").fill(`New ${way}`)
        await tab.keyboard.press("Enter")
        await leave(tab)
        net.lag = 100
        const next = tab.isClosed() ? await visit("Other.md") : tab
        check(await until(() => existsSync(join(vault, `New ${way}.md`))), `a file gets the name that was typed right before ${way}`)
        await next.close()
      }
    },
    async "code that is loaded ahead"() {
      const { visit } = await start("block")
      let broken
      const tab = await visit("Other.md", (tab) => {
        broken = tab.waitForEvent("requestfailed")
        return tab.route("**/assets/Pdf-*", (route) => route.abort())
      })
      await broken
      await sleep(500)
      check(!failures.some((text) => /preload|import/.test(text)), "a page that loses its connection while it loads the code of other pages has no error")
      await tab.close()
    },
    async "a service worker that does not arrive"() {
      const { net, visit } = await start()
      let refused = false
      net.refuses = (request) => request.includes("GET /sw.js") && (refused = true)
      const tab = await visit("Other.md")
      await until(() => refused)
      await sleep(500)
      check(refused && !failures.some((text) => /service ?worker|sw\.js/i.test(text)), "a page that loses its connection while it loads its service worker has no error")
      await tab.close()
    },
  }
  // Each has its own server, so they do not wait for each other.
  const done = await Promise.allSettled(Object.values(parts).map((part) => part()))
  done.forEach(({ reason }, i) => reason && failures.push(`${name}: ${Object.keys(parts)[i]}: ${reason.message}`))
  await Promise.all(running.map((it) => it.end()))
}
await browser.close()
if (failures.length) throw new Error(`FAIL ${failures.join("\n")}`)
