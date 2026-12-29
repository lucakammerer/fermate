// What the servers make of `ago`: node check/ago.mjs TypeScript|Rust
import { spawn } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const name = process.argv[2]
const vault = mkdtempSync(join(tmpdir(), "check-"))
const values = { none: undefined, negative: -5, "an hour": 3600000, "a string": "3600000", words: '"abc"', "null": null, half: 3.5, "ten days": 864000000, "from 1970": Date.now() - 60000, "60 years": 1.9e12, "3000 years": 1e14, "1e15": 1e15, "9e15": 9e15, "2^63-1": "RAW9223372036854775807", "2^63": "RAW9223372036854775808", "1e300": 1e300, "a list": [5], "true": true, object: {} }
const keys = Object.keys(values)
writeFileSync(join(vault, "Cards.md"), keys.map((k, i) => `- ago ${i} >> answer ^g-aaaa${String(i).padStart(2, "0")}\n`).join(""))
writeFileSync(join(vault, "Locked.md"), "- locked >> answer\n")
const port = name === "Rust" ? 4901 : 4900
const [bin, ...args] = name === "Rust" ? ["target/debug/fermate-server"] : [process.execPath, "packages/cli/dist/fermate.js", "serve", "--port", String(port)]
const start = async () => {
  const server = spawn(bin, args, { env: { ...process.env, FERMATE_VAULT: vault, FERMATE_WEB_DIR: "apps/web/dist", PORT: String(port) }, stdio: "inherit" })
  while (!(await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null))) await sleep(50)
  return server
}
let server = await start()
const log = () => (existsSync(join(vault, ".fermate/reviews.jsonl")) ? readFileSync(join(vault, ".fermate/reviews.jsonl"), "utf8").trim().split("\n").filter(Boolean) : [])
const post = async (body) => {
  const text = JSON.stringify(body).replace(/"RAW(\d+)"/, "$1")
  const res = await fetch(`http://127.0.0.1:${port}/api/grade`, { method: "POST", headers: { "Content-Type": "application/json" }, body: text })
  return [res.status, (await res.text()).slice(0, 110)]
}
for (const [i, k] of keys.entries()) {
  const body = { key: `g-aaaa${String(i).padStart(2, "0")}:f`, rating: 3, id: `id${i}`, reps: 0, ago: values[k] }
  const before = log().length
  const first = await post(body)
  const second = await post(body)
  const lines = log().slice(before)
  const row = (await (await fetch(`http://127.0.0.1:${port}/api/cards`)).json()).find((c) => c.key === body.key)
  console.log(`RESULT ${name} ago ${k}: ${first[0]}, again ${second[0]}, lines ${lines.length}, ts ${lines[0] && JSON.parse(lines[0]).ts}, reps ${row?.reps}, due ${row?.due}${first[0] === 200 ? "" : ` ${first[1]}`}`)
}
chmodSync(join(vault, "Locked.md"), 0o444)
chmodSync(vault, 0o555)
const locked = (await (await fetch(`http://127.0.0.1:${port}/api/cards?path=Locked.md`)).json())[0]
console.log(`RESULT ${name} a new card in a folder that cannot be written: ${await post({ key: locked.key, rating: 3, id: "locked", reps: 0 })}`)
chmodSync(vault, 0o755)
const reps = async () => (await (await fetch(`http://127.0.0.1:${port}/api/cards`)).json()).map((c) => c.reps).join("")
const before = await reps()
server.kill()
await sleep(500)
server = await start()
console.log(`RESULT ${name} reps before and after a restart: ${before} ${await reps()}; stats ${(await fetch(`http://127.0.0.1:${port}/api/stats`)).status}`)
server.kill()
