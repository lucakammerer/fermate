/* eslint-disable no-undef */
import { spawn } from "node:child_process"
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Vault } from "../packages/core/src/node/index.ts"

const [root, shots] = process.argv.slice(2)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const home = mkdtempSync(join(tmpdir(), "home-"))
const vault = join(home, "Notes")
const at = (path) => join(vault, path)
const read = (path) => (existsSync(at(path)) ? readFileSync(at(path), "utf8") : "")
const LOG = ".fermate/reviews.jsonl"
const logged = () => read(LOG).split("\n").filter(Boolean).map((l) => JSON.parse(l))

mkdirSync(at(".obsidian/plugins/fermate"), { recursive: true })
for (const f of ["main.js", "manifest.json", "styles.css"]) cpSync(`plugins/obsidian/${f}`, at(`.obsidian/plugins/fermate/${f}`))
writeFileSync(at(".obsidian/community-plugins.json"), '["fermate"]')
writeFileSync(at("Bio.md"), "# Cells\n\n- Nucleus >> DNA\n- Ribosome >> Protein\n- Lysosome >> Enzymes\n- Golgi >> Sorting\n\n> Quote >> no card\n\n```cpp\ncout << 1;\n```\n\n- The {{mitochondrion}} makes ATP\n")
for (const name of ["End", "Line", "Below", "Word"]) writeFileSync(at(`Open ${name}.md`), `# ${name}\n\n- ${name} question >> answer\n- Other >> thing\n`)
mkdirSync(join(home, ".config/obsidian"), { recursive: true })
writeFileSync(join(home, ".config/obsidian/obsidian.json"), JSON.stringify({ vaults: { abcdef0123456789: { path: vault, ts: Date.now(), open: true } } }))

const app = spawn(join(root, "obsidian"), ["--no-sandbox", "--disable-gpu", "--remote-debugging-port=9222"], { env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config") }, stdio: "inherit" })

async function until(what, get, ms = 15_000) {
  const end = Date.now() + ms
  for (;;) {
    const got = await Promise.resolve().then(get).catch(() => undefined)
    if (got) return got
    if (Date.now() > end) throw new Error(`Never came: ${what}`)
    await sleep(100)
  }
}

const target = await until("the window", async () => (await (await fetch("http://127.0.0.1:9222/json")).json()).find((t) => t.type === "page" && t.url.includes("index.html")), 60_000)
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
let n = 0
const waiting = new Map()
ws.onmessage = ({ data }) => {
  const m = JSON.parse(data)
  if (m.id) waiting.get(m.id)(m)
  else if (m.method === "Runtime.exceptionThrown") console.log("PAGE ERROR", m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
  else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") console.log("CONSOLE", ...m.params.args.map((a) => a.description ?? a.value))
}
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    waiting.set(++n, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)))
    ws.send(JSON.stringify({ id: n, method, params }))
  })
async function run(expression) {
  const r = await send("Runtime.evaluate", { expression: `(async () => { const plugin = app.plugins?.plugins.fermate; ${expression} })()`, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}
const KEYS = { " ": ["Space", 32], Enter: ["Enter", 13], Escape: ["Escape", 27], Tab: ["Tab", 9] }
async function press(key, { times = 1, gap = 30 } = {}) {
  const [code, vk] = KEYS[key] ?? [/\d/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)]
  const base = { key, code, windowsVirtualKeyCode: vk }
  const text = key.length === 1 ? key : key === "Enter" ? "\r" : undefined
  for (let i = 0; i < times; i++) {
    await send("Input.dispatchKeyEvent", { ...base, type: "keyDown", text, autoRepeat: i > 0 })
    await sleep(gap)
  }
  await send("Input.dispatchKeyEvent", { ...base, type: "keyUp" })
}
const shot = async (name) => writeFileSync(join(shots, `${name}.png`), Buffer.from((await send("Page.captureScreenshot")).data, "base64"))
const modal = () => run(`return document.querySelector(".fermate-modal")?.innerText ?? ""`)
const open = async () => {
  await run(`app.commands.executeCommandById("fermate:review")`)
  await until("the review", () => modal())
  await sleep(400)
}
const close = async () => {
  for (let i = 0; i < 3 && (await modal()); i++) await press("Escape").then(() => sleep(200))
}

let failed = 0
async function check(name, test) {
  try {
    const more = await test()
    console.log(`PASS ${name}${more === undefined ? "" : `: ${typeof more === "string" ? more : JSON.stringify(more)}`}`)
  } catch (e) {
    failed++
    console.log(`FAIL ${name}: ${e.message}`)
    await shot(`failed ${name.slice(0, 40).replace(/\W+/g, " ")}`).catch(() => {})
  }
  await close().catch(() => {})
}
const same = (got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${JSON.stringify(got)} instead of ${JSON.stringify(want)}`)
}

await send("Runtime.enable")
await send("Page.enable")
await until("Obsidian", () => run(`return app.workspace.layoutReady`), 60_000)
await sleep(1500)
await shot("00 start")
await run(`[...document.querySelectorAll("button")].find((b) => /trust/i.test(b.textContent) && !/restricted|don/i.test(b.textContent))?.click()`)
await until("the plugin", () => run(`return !!plugin`), 20_000)
await sleep(1000)
await run(`app.setting?.close()`)

await check("the count of due cards is in the status bar", async () => {
  const text = await until("a count", () => run(`return document.querySelector(".fermate-status")?.textContent`))
  return `Obsidian ${await run(`return navigator.userAgent.match(/obsidian\\/\\S+/)[0]`)}, ${text}`
})
await check("a grade writes the id into the note and the review into the log", async () => {
  await open()
  await shot("01 question")
  await press(" ")
  await sleep(500)
  await shot("02 answer")
  await press("3")
  const [entry] = await until("the review in the log", () => logged().length && logged())
  await sleep(500)
  await shot("03 next card")
  const id = entry.key.split(":")[0]
  if (!read("Bio.md").includes(`- Nucleus >> DNA ^${id}\n`)) throw new Error(`No ${id} in ${read("Bio.md")}`)
  return { entry, line: read("Bio.md").split("\n").find((l) => l.includes(id)), modal: await modal() }
})
await check("Space that is held down gives no grade", async () => {
  const before = logged().length
  await open()
  await press(" ", { times: 30 })
  await sleep(800)
  same(logged().length - before, 0)
})
await check("two fast presses of a grade count once", async () => {
  const before = logged().length
  await open()
  await press(" ")
  await sleep(500)
  await run(`for (let i = 0; i < 2; i++) document.dispatchEvent(new KeyboardEvent("keydown", { key: "4", code: "Digit4", bubbles: true }))`)
  await sleep(1500)
  same(logged().length - before, 1)
})
await check("a review of another program is noticed in a minute", async () => {
  await run(`window.raws = []; app.vault.on("raw", (p) => window.raws.push(p))`)
  const text = () => run(`return document.querySelector(".fermate-status").textContent`)
  const before = await text()
  const card = await run(`return plugin.queue().find((c) => c.blockId && !plugin.states.has(c.key))?.key ?? plugin.queue().find((c) => c.blockId)?.key`)
  appendFileSync(at(LOG), `${JSON.stringify({ id: "outside", key: card ?? "g-aaaaaa:f", rating: 4, ts: new Date().toISOString() })}\n`)
  const seen = await until("the review", () => run(`return plugin.entries.some((e) => e.id === "outside")`), 65_000).catch((e) => e.message)
  const raws = await run(`return window.raws`)
  if (seen !== true) throw new Error(`${seen}, raw events: ${JSON.stringify(raws)}`)
  return { card, before, after: await text(), raws }
})

/** Types while the note has the text on the disk, and grades its card before Obsidian saves. */
async function gradeWhileTyping(name, type) {
  const path = `Open ${name}.md`
  await run(`await app.workspace.getLeaf().openFile(app.vault.getAbstractFileByPath("${path}"), { state: { mode: "source" } })`)
  await sleep(500)
  await run(`await plugin.refresh()`)
  const typed = await run(`
    const editor = app.workspace.activeLeaf.view.editor
    ${type}
    const grade = () => plugin.grade(plugin.cards.find((c) => c.path === "${path}" && c.front.includes("question")), 3, 1)
    let error
    await grade().catch(async (e) => {
      error = e.message
      await plugin.refresh()
      await grade()
    })
    return { editor: editor.getValue(), error }`)
  await sleep(3500)
  const disk = read(path)
  const editor = await run(`return app.workspace.activeLeaf.view.editor.getValue()`)
  const last = logged().at(-1)
  return { typed, disk, editor, last: last.key, isIdValid: new RegExp(` \\^${last.key.split(":")[0]}(\\n|$)`).test(disk) }
}
for (const [name, type, want] of [
  ["Below", `editor.replaceRange("typed below\\n", { line: 4, ch: 0 })`, "typed below"],
  ["Word", `editor.replaceRange("new ", { line: 2, ch: 2 })`, "new Word"],
  ["End", `editor.replaceRange(" and more", { line: 2, ch: editor.getLine(2).length })`, "answer and more"],
  ["Line", `editor.replaceRange("\\n- Fresh >> card", { line: 2, ch: editor.getLine(2).length })`, "\n- Fresh >> card"],
])
  await check(`nothing is lost when a card is graded while its open note is not saved: ${name}`, async () => {
    const r = await gradeWhileTyping(name, type)
    await shot(`04 typing ${name}`)
    if (!r.disk.includes(want) || !r.isIdValid || r.disk !== r.editor) throw new Error(JSON.stringify(r))
    return r
  })

await check("marks in the editor and the reading view", async () => {
  await run(`await app.workspace.getLeaf().openFile(app.vault.getAbstractFileByPath("Bio.md"), { state: { mode: "source" } })`)
  await sleep(800)
  await shot("05 editor light")
  const editor = await run(`return [...document.querySelectorAll(".cm-line.fermate-card")].map((l) => l.textContent)`)
  await run(`await app.workspace.activeLeaf.setViewState({ type: "markdown", state: { file: "Bio.md", mode: "preview" } })`)
  await sleep(800)
  const reading = await run(`return [...document.querySelectorAll(".markdown-reading-view .fermate-card")].map((l) => l.textContent)`)
  await run(`app.changeTheme("obsidian")`)
  await sleep(500)
  await shot("06 reading dark")
  return { editor, reading }
})
await check("the review in dark", async () => {
  await open()
  await press(" ")
  await sleep(500)
  await shot("07 answer dark")
})
await check("turning the plugin off and on leaves nothing behind", async () => {
  await open()
  await run(`await app.plugins.disablePlugin("fermate")`)
  await sleep(300)
  const off = await run(`return [document.querySelectorAll(".fermate-status").length, document.querySelectorAll(".fermate-modal").length, document.querySelectorAll('[aria-label="Review due cards"]').length]`)
  await close()
  await run(`await app.plugins.enablePlugin("fermate")`)
  await sleep(1000)
  const on = await run(`return document.querySelectorAll(".fermate-status").length`)
  return { "status, windows and icons when off": off, "status when on": on }
})
await check("append makes a file that is not there", async () => {
  await run(`await app.vault.adapter.append(".fermate/probe.txt", "a\\n")`)
  same(read(".fermate/probe.txt"), "a\n")
})
await check("a byte order mark survives an id", async () => {
  writeFileSync(at("Mark.md"), "\uFEFF- Mark >> kept\r\n")
  await until("the card", () => run(`await plugin.refresh(); return plugin.cards.some((c) => c.path === "Mark.md")`))
  await run(`await plugin.grade(plugin.cards.find((c) => c.path === "Mark.md"), 3, 1)`)
  const text = read("Mark.md")
  if (!/^\uFEFF- Mark >> kept \^g-\w{6}\r\n$/.test(text)) throw new Error(JSON.stringify(text))
})
await check("Fermate and the plugin work in one folder at the same time", async () => {
  const fermate = await Vault.open(vault, { watch: true })
  try {
    writeFileSync(at("Both.md"), "- Zebra >> stripes\n- Zoo >> animals\n")
    await until("the cards in both", async () => (await run(`await plugin.refresh(); return plugin.cards.filter((c) => c.path === "Both.md").length`)) === 2 && fermate.cards().filter((c) => c.path === "Both.md").length === 2)
    const queues = [await run(`return plugin.queue().map((c) => c.key)`), fermate.queue().map((c) => c.key)]
    same(queues[0], queues[1])
    await open()
    await press(" ")
    await sleep(500)
    const shown = fermate.queue()[0]
    const { key } = await fermate.grade(shown.key, 1, { src: "web" })
    await press("3")
    await sleep(1000)
    const notice = await run(`return [...document.querySelectorAll(".notice")].map((n) => n.textContent).join()`)
    await shot("08 graded elsewhere")
    same(logged().filter((e) => e.key === key).map((e) => e.src), ["web"])
    const before = logged().length
    await press(" ")
    await sleep(500)
    await press("4")
    await until("the review of the plugin in Fermate", () => fermate.reviewEntries().length === before + 1)
    await press("u")
    await until("the undo in Fermate", () => "undo" in fermate.reviewEntries().at(-1))
    return { notice, both: read("Both.md") }
  } finally {
    await fermate.close()
  }
})
await check("both grade 40 new cards of one note at once", async () => {
  const fermate = await Vault.open(vault, { watch: true })
  try {
    writeFileSync(at("Race.md"), Array.from({ length: 80 }, (_, i) => `- Race ${i} >> answer ${i}\n`).join(""))
    await until("the cards in both", async () => (await run(`await plugin.refresh(); return plugin.cards.filter((c) => c.path === "Race.md").length`)) === 80 && fermate.cards().filter((c) => c.path === "Race.md").length === 80)
    const before = logged().length
    const keys = fermate.cards().filter((c) => c.path === "Race.md").map((c) => c.key)
    const refused = []
    const own = run(`
      const cards = plugin.cards.filter((c) => c.path === "Race.md").slice(40)
      const refused = []
      for (const c of cards) await plugin.grade(c, 3, 1).catch((e) => refused.push(e.message))
      return refused`)
    for (const key of keys.slice(0, 40)) await fermate.grade(key, 3, { src: "web" }).catch((e) => refused.push(e.message))
    const all = { web: refused, obsidian: await own }
    await sleep(1000)
    const text = read("Race.md")
    const added = logged().slice(before)
    const orphans = added.filter((e) => !text.includes(` ^${e.key.split(":")[0]}\n`)).map((e) => e.src)
    const bySrc = (src) => added.filter((e) => e.src === src).length
    return { refused: all, logged: { web: bySrc("web"), obsidian: bySrc("obsidian") }, "reviews whose id is not in the note": orphans, lines: text.split("\n").length - 1, "cards with two ids": (text.match(/\^g-\w{6} \^g-/g) ?? []).length }
  } finally {
    await fermate.close()
  }
})
await check("typing in a note with 10,000 cards", async () => {
  writeFileSync(at("Large.md"), Array.from({ length: 10_000 }, (_, i) => `- Question ${i} >> an answer that has some more words\n`).join(""))
  await sleep(3000)
  await run(`await app.workspace.getLeaf().openFile(app.vault.getAbstractFileByPath("Large.md"), { state: { mode: "source" } })`)
  await sleep(1500)
  return run(`const e = app.workspace.activeLeaf.view.editor; const t = []; for (let i = 0; i < 20; i++) { const s = performance.now(); e.replaceRange("x", { line: 5, ch: 5 }); t.push(Math.round(performance.now() - s)) } return "ms for each key: " + t.join(" ")`)
})

console.log("LOG", JSON.stringify(logged()))
ws.close()
app.kill()
process.exit(failed ? 1 : 0)
