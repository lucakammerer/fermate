// Another program writes or deletes a note as soon as a save is on the disk. Is there an event for it?
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
const [name, ...command] = process.argv.slice(2)
const vault = mkdtempSync(join(tmpdir(), "quick-"))
const base = "http://127.0.0.1:20900"
const server = spawn(command[0], command.slice(1), { env: { ...process.env, FERMATE_VAULT: vault, FERMATE_WEB_DIR: "apps/web/dist", PORT: "20900" }, stdio: ["ignore", "ignore", "inherit"] })
while (!(await fetch(`${base}/api/health`).catch(() => null))) await sleep(50)
const events = []
;(async () => {
  for await (const part of (await fetch(`${base}/api/events`)).body) events.push(...Buffer.from(part).toString().split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))))
})().catch(() => {})
await sleep(500)
const other = `
const { readFileSync, writeFileSync, rmSync } = require("node:fs")
process.on("message", ([file, mine, theirs]) => {
  for (;;) { let now; try { now = readFileSync(file, "utf8") } catch {} if (now === mine) break }
  if (theirs === null) rmSync(file); else writeFileSync(file, theirs)
  process.send("done")
})`
const program = spawn(process.execPath, ["-e", other], { stdio: ["ignore", "inherit", "inherit", "ipc"] })
for (const kind of ["writes", "deletes"]) {
  let lost = 0
  const rounds = 150
  for (let i = 0; i < rounds; i++) {
    const path = `${kind} ${i}.md`
    const [mine, theirs] = ["- mine\n", kind === "writes" ? "- theirs\n" : null]
    const done = new Promise((r) => program.once("message", r))
    program.send([join(vault, path), mine, theirs])
    await sleep(20)
    await fetch(`${base}/api/file`, { method: "PUT", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ path, content: mine, baseHash: null }) }).then(async (r) => r.ok || console.log(r.status, await r.text()))
    await done
    const told = () => events.some((e) => e.path === path && (theirs === null ? e.deleted : e.hash === createHash("sha1").update(theirs).digest("hex")))
    for (const end = Date.now() + 3000; !told() && Date.now() < end; ) await sleep(20)
    if (!told()) lost++ || console.log("QUICK first", JSON.stringify(events.filter((e) => e.path === path)))
  }
  console.log(`QUICK ${name}: another program ${kind} right after a save, ${lost} of ${rounds} times without an event`)
}
program.kill()
server.kill()
rmSync(vault, { recursive: true, force: true })
process.exit(0)
