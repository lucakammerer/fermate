import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { connect, createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout } from "node:timers"
import { setTimeout as sleep } from "node:timers/promises"
import playwright from "playwright-core"

const engine = process.env.BROWSER
const run = async (name, { idle = 0, lag: slow = 1500, prefs, quit = false, n = 3 }) => {
  const vault = mkdtempSync(join(tmpdir(), "probe-"))
  writeFileSync(join(vault, "Other.md"), "- other\n")
  writeFileSync(join(vault, "Cards.md"), [0, 1, 2].map((i) => `- question ${i} >> answer ${i}\n`).join(""))
  let lag = 100
  const target = 20000 + Math.floor(Math.random() * 20000)
  const server = spawn(process.execPath, ["packages/cli/dist/fermate.js", "serve", "--port", String(target)], { env: { ...process.env, FERMATE_VAULT: vault, FERMATE_WEB_DIR: "apps/web/dist" }, stdio: ["ignore", "ignore", "inherit"] })
  while (!(await fetch(`http://127.0.0.1:${target}/api/health`).catch(() => null))) await sleep(50)
  const proxy = createServer((client) => {
    const upstream = connect(target, "127.0.0.1")
    client.on("data", (data) => setTimeout(() => upstream.write(data), lag))
    upstream.pipe(client)
    for (const [from, to] of [[client, upstream], [upstream, client]]) from.on("error", () => {}).on("close", () => to.destroy())
  })
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r))
  const url = `http://127.0.0.1:${proxy.address().port}`
  const profile = mkdtempSync(join(tmpdir(), "profile-"))
  const start = () => playwright[engine].launchPersistentContext(profile, { headless: true, locale: "en-US", ...(engine === "firefox" && prefs && { firefoxUserPrefs: prefs }) })
  let visitor = await start()
  const log = () => (existsSync(join(vault, ".fermate/reviews.jsonl")) ? readFileSync(join(vault, ".fermate/reviews.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).rating) : [])
  let tab = await visitor.newPage()
  await tab.goto(`${url}/note/Other.md`)
  await tab.waitForFunction(() => navigator.serviceWorker.controller)
  await tab.goto(`${url}/review?path=Cards.md`)
  await tab.locator("main .sheet .card-body", { hasText: "question 0" }).waitFor()
  await sleep(idle)
  lag = slow
  for (const [i, key] of ["3", "1", "4"].slice(0, n).entries()) {
    await tab.locator("main .sheet:not([inert]) h1", { hasText: `question ${i}` }).waitFor()
    await tab.keyboard.press("Space")
    await tab.locator("button", { hasText: "Again" }).waitFor()
    await tab.keyboard.press(key)
  }
  if (quit) await visitor.close()
  else await Promise.all([tab.waitForEvent("close"), tab.close({ runBeforeUnload: true })])
  await sleep(4000)
  const closed = log()
  lag = 100
  if (quit) visitor = await start()
  tab = await visitor.newPage()
  await tab.goto(`${url}/note/Other.md`)
  await sleep(5000)
  console.log(`PROBE ${engine} ${name}: ${closed.length} of ${n} after closing [${closed}], ${log().length} after the next visit [${log()}]`)
  await visitor.close()
  server.kill()
  proxy.close()
}
const variants = {
  plain: {},
  fast: { lag: 0, n: 1 },
  idle: { idle: 45_000 },
  "idle, one": { idle: 45_000, lag: 100, n: 1 },
  "worker stops": { prefs: { "dom.serviceWorkers.idle_timeout": 0, "dom.serviceWorkers.idle_extended_timeout": 0 } },
  "worker stops, one": { lag: 100, n: 1, prefs: { "dom.serviceWorkers.idle_timeout": 0, "dom.serviceWorkers.idle_extended_timeout": 0 } },
  "very slow": { lag: 25_000 },
  quit: { quit: true },
  "quit, one": { quit: true, lag: 100, n: 1 },
}
await Promise.all(Object.entries(variants).map(([name, v]) => run(name, v).catch((e) => console.log(`PROBE ${engine} ${name}: ERROR ${e.message.slice(0, 200)}`))))
process.exit()
