/* eslint-disable no-undef */
import { spawn } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

export const LOG = ".fermate/reviews.jsonl"
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export async function until(what, get, ms = 15_000) {
  const end = Date.now() + ms
  for (;;) {
    const got = await Promise.resolve().then(get).catch(() => undefined)
    if (got) return got
    if (Date.now() > end) throw new Error(`Never came: ${what}`)
    await sleep(50)
  }
}
const KEYS = { " ": ["Space", 32], Enter: ["Enter", 13], Escape: ["Escape", 27], Tab: ["Tab", 9] }

export async function start({ root, plugin = "plugins/obsidian", notes = {}, port = 9222, prefix = [] }) {
  const home = mkdtempSync(join(tmpdir(), "home-"))
  const vault = join(home, "Notes")
  const at = (path) => join(vault, path)
  const put = (path, text) => (mkdirSync(dirname(at(path)), { recursive: true }), writeFileSync(at(path), text))
  const read = (path) => (existsSync(at(path)) ? readFileSync(at(path), "utf8") : "")
  const logged = () => read(LOG).split("\n").filter(Boolean).map((l) => JSON.parse(l))
  mkdirSync(at(".obsidian/plugins/fermate"), { recursive: true })
  for (const f of ["main.js", "manifest.json", "styles.css"]) cpSync(join(plugin, f), at(`.obsidian/plugins/fermate/${f}`))
  put(".obsidian/community-plugins.json", '["fermate"]')
  for (const [path, text] of Object.entries(notes)) put(path, text)
  mkdirSync(join(home, ".config/obsidian"), { recursive: true })
  writeFileSync(join(home, ".config/obsidian/obsidian.json"), JSON.stringify({ vaults: { abcdef0123456789: { path: vault, ts: Date.now(), open: true } } }))
  const app = spawn(prefix[0] ?? join(root, "obsidian"), [...(prefix.length ? [...prefix.slice(1), join(root, "obsidian")] : []), "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`], { env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config") }, stdio: "ignore" })
  const target = await until("the window", async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page" && t.url.includes("index.html")), 60_000)
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r) => (ws.onopen = r))
  let n = 0
  const waiting = new Map()
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.id) waiting.get(m.id)(m)
    else if (m.method === "Runtime.exceptionThrown") console.log("PAGE ERROR", (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300))
  }
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      waiting.set(++n, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)))
      ws.send(JSON.stringify({ id: n, method, params }))
    })
  async function run(expression) {
    const r = await send("Runtime.evaluate", { expression: `(async () => { const plugin = app.plugins?.plugins.fermate; const file = (p) => app.vault.getAbstractFileByPath(p); ${expression} })()`, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
  async function press(key, { times = 1, gap = 0 } = {}) {
    const [code, vk] = KEYS[key] ?? [/\d/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)]
    const base = { key, code, windowsVirtualKeyCode: vk }
    const text = key.length === 1 ? key : key === "Enter" ? "\r" : undefined
    for (let i = 0; i < times; i++) {
      await send("Input.dispatchKeyEvent", { ...base, type: "keyDown", text, autoRepeat: i > 0 })
      if (gap) await sleep(gap)
    }
    await send("Input.dispatchKeyEvent", { ...base, type: "keyUp" })
  }
  async function click(selector, index = 0, count = 1, gap = 100) {
    const at = await run(`const r = document.querySelectorAll(${JSON.stringify(selector)})[${index}].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }`)
    for (let i = 1; i <= count; i++) {
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: i })
      if (i < count) await sleep(gap)
    }
  }
  const modal = () => run(`return document.querySelector(".fermate-modal")?.innerText ?? ""`)
  const notices = () => run(`const t = [...document.querySelectorAll(".notice")].map((n) => n.textContent); document.querySelectorAll(".notice").forEach((n) => n.remove()); return t`)
  const review = async () => {
    await run(`app.commands.executeCommandById("fermate:review")`)
    await until("a card", async () => /Show answer|Nothing due/.test(await modal()))
  }
  const close = async () => {
    for (let i = 0; i < 4 && (await modal()); i++) await press("Escape").then(() => sleep(200))
  }
  await send("Runtime.enable")
  await send("Page.enable")
  await until("Obsidian", () => run(`return app.workspace.layoutReady`), 120_000)
  await until("the plugin", async () => {
    await run(`[...document.querySelectorAll("button")].find((b) => /trust/i.test(b.textContent) && !/restricted|don/i.test(b.textContent))?.click()`)
    return run(`return !!plugin`)
  }, 60_000)
  await sleep(800)
  await run(`app.setting?.close()`)
  const open = (path, mode = "source", leaf = "false") => run(`await app.workspace.getLeaf(${leaf}).openFile(file(${JSON.stringify(path)}), { state: { mode: "${mode}" } })`)
  return { app, home, vault, at, put, read, logged, send, run, press, click, modal, notices, review, close, open, kill: () => (ws.close(), app.kill()) }
}

export async function step(name, test, ob) {
  try {
    const got = await test()
    console.log(`\n== ${name}\n${typeof got === "string" ? got : JSON.stringify(got, null, 1)}`)
  } catch (e) {
    console.log(`\n== ${name}\nERROR ${e.message}`)
  }
  if (ob) await ob.close().catch(() => {})
}
