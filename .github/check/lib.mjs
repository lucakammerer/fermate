import { spawn } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs"
import { connect, createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import playwright from "playwright-core"

export { sleep, join, existsSync, rmSync, writeFileSync }
export const engine = process.env.BROWSER || "chromium"
export const kind = process.env.SERVER || "typescript"
export const browser = await playwright[engine].launch()
export const PDF = readFileSync("demo-vault/Rechnerarchitektur/Caches in a Nutshell.pdf")
export const webs = (process.env.REFS || "plugin steady").split(" ")

const bad = []
let now = ""
export const note = (...x) => console.log(`     [${now}]`, ...x)
export const check = (ok, msg) => {
  console.log(`${ok ? "ok  " : "FAIL"} [${now}] ${msg}`)
  if (!ok) bad.push(`[${now}] ${msg}`)
  return ok
}
export const until = async (ok, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (await ok().catch(() => false)) return true
  return false
}

let nextPort = 21_000
const listen = (server, port) => new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", () => resolve(server)))
const freePort = async () => {
  for (;;) {
    const port = nextPort++
    const s = await listen(createServer(), port).catch(() => null)
    if (!s) continue
    await new Promise((r) => s.close(r))
    return port
  }
}

export async function setUp(web, { env = {}, files = {} } = {}) {
  const vault = mkdtempSync(join(tmpdir(), "check-"))
  const put = (path, text) => (mkdirSync(dirname(join(vault, path)), { recursive: true }), writeFileSync(join(vault, path), text))
  const read = (path) => readFileSync(join(vault, path), "utf8")
  put("Other.md", "- other\n")
  for (const [p, t] of Object.entries(files)) put(p, t)
  const target = await freePort()
  const run = kind === "rust" ? [join("target", "debug/fermate-server")] : [process.execPath, "packages/cli/dist/fermate.js", "serve", "--port", String(target)]
  const server = spawn(run[0], run.slice(1), { env: { ...process.env, FERMATE_VAULT: vault, FERMATE_WEB_DIR: `web/${web}`, PORT: String(target), ...env }, stdio: ["ignore", "ignore", "inherit"] })
  while (!(await fetch(`http://127.0.0.1:${target}/api/health`).catch(() => null))) await sleep(50)
  const sockets = new Set()
  const net = { lag: 20, requests: [], eventsFor: 0 }
  const make = () =>
    createServer((client) => {
      const up = connect(target, "127.0.0.1")
      client.on("data", (data) => {
        const line = data.toString("latin1").split("\r\n")[0]
        if (/HTTP\/1\.1$/.test(line)) net.requests.push({ at: Date.now(), line })
        if (net.eventsFor && line.includes("/api/events")) setTimeout(() => client.destroy(), net.eventsFor)
        setTimeout(() => up.writable && up.write(data), net.lag)
      })
      const wait = Math.random() * (net.uneven ?? 0)
      if (wait) up.on("data", (data) => setTimeout(() => client.writable && client.write(data), wait)).on("end", () => setTimeout(() => client.end(), wait + 5))
      else up.pipe(client)
      for (const [a, b] of [[client, up], [up, client]]) {
        sockets.add(a)
        a.on("error", () => {}).on("close", () => (sockets.delete(a), setTimeout(() => b.destroy(), net.uneven ? 1000 : 0)))
      }
    })
  const port = await freePort()
  let proxy = await listen(make(), port)
  const down = () => {
    proxy.close()
    for (const s of sockets) s.destroy()
  }
  const up = async () => void (proxy = await listen(make(), port))
  const base = `http://127.0.0.1:${port}`
  const context = await browser.newContext({ locale: "en-US", serviceWorkers: "block" })
  await context.addInitScript(() => {
    const { EventSource } = window
    window.__events = []
    window.__open = 0
    window.EventSource = class extends EventSource {
      constructor(url) {
        super(url)
        this.addEventListener("open", () => window.__open++)
        this.addEventListener("message", (m) => window.__events.push(m.data))
      }
    }
  })
  const url = (path, side) => `${base}/${/\.pdf$/.test(path) ? "pdf" : "note"}/${encodeURIComponent(path)}${side ? `?side=${encodeURIComponent(side)}` : ""}`
  const errors = []
  const tabOf = async () => {
    const tab = await context.newPage()
    tab.on("pageerror", (e) => errors.push(`${e.name}: ${e.message}`))
    tab.on("console", (m) => m.type() === "error" && !/Failed to load resource|status of/.test(m.text()) && errors.push(`console: ${m.text().slice(0, 300)}`))
    return tab
  }
  const open = async (path, side) => {
    const tab = await tabOf()
    await tab.goto(url(path, side))
    await tab.waitForFunction(() => window.__open)
    await sleep(700)
    return tab
  }
  const end = async () => {
    await context.close()
    down()
    await new Promise((r) => server.once("exit", r).kill())
    rmSync(vault, { recursive: true, force: true })
  }
  return { vault, put, read, net, down, up, base, url, context, tabOf, open, end, errors, target }
}

export const shown = async (tab, pane = "main") => (await tab.locator(`${pane} .cm-line`).allInnerTexts()).join("\n").trim()
export const type = async (tab, text, pane = "main") => {
  await tab.locator(`${pane} .cm-content`).click()
  await tab.keyboard.press("ControlOrMeta+End")
  await tab.keyboard.type(text)
}

/** Runs all parts for each web app and tells everything at the end. */
export async function run(parts) {
  const only = process.env.ONLY
  for (const web of webs)
    for (const [name, part] of Object.entries(parts)) {
      if (only && !name.includes(only)) continue
      now = `${web} ${engine} ${kind}`
      console.log(`\n== [${now}] ${name}`)
      try {
        await part(web)
      } catch (e) {
        check(false, `${name}: ${e.message.split("\n").slice(0, 3).join(" | ")}`)
      }
    }
  await browser.close()
  console.log(`\n${bad.length} failed\n${bad.join("\n")}`)
  // What only the version before does is no failure of this one.
  process.exit(bad.some((b) => b.startsWith("[steady")) ? 1 : 0)
}
