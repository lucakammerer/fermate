/** A program that does not know Fermate. What it says it has written, the system has confirmed. */
import fs from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
const [mode, dir, log, most, name] = process.argv.slice(2)
let running = true
process.stdin.on("data", () => (running = false))
console.log("running")
const wait = () => {
  if (most.startsWith("=")) return sleep(Number(most.slice(1)))
  const ms = Math.random() * Number(most)
  return ms < 1 ? new Promise((r) => setImmediate(r)) : sleep(ms)
}
const notes = (at, out = []) => {
  for (const e of fs.readdirSync(at, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue
    if (e.isDirectory()) {
      try {
        notes(join(at, e.name), out)
      } catch {}
    } else if (e.name.endsWith(".md")) out.push(join(at, e.name))
  }
  return out
}
let n = 0
if (mode === "append") {
  const sure = fs.openSync(log, "a")
  while (running) {
    const all = name ? [join(dir, name)] : notes(dir).sort().slice(-3)
    const file = all[Math.floor(Math.random() * all.length)]
    const line = `- outside ${process.pid} ${++n}`
    try {
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND)
      try {
        fs.writeSync(fd, `${line}\n`)
      } finally {
        fs.closeSync(fd)
      }
      fs.writeSync(sure, `${line}\n`)
    } catch (e) {
      if (!["ENOENT", "EPERM", "EBUSY", "EACCES"].includes(e.code)) throw e
    }
    await wait()
  }
} else {
  // Saves the whole text like Obsidian ("save") or like most editors ("replace"), and looks 60 ms later whether it is still there.
  const file = join(dir, name)
  let lost = 0
  while (running) {
    const mark = `version ${++n};`
    const text = `# Note\n\n${mark}\n${"- a line of the note\n".repeat(100)}`
    if (mode === "save") await fs.promises.writeFile(file, text)
    else {
      fs.writeFileSync(`${file}.new`, text)
      try {
        fs.renameSync(`${file}.new`, file)
      } catch {
        continue
      }
    }
    await sleep(60)
    let now = ""
    for (let i = 0; i < 5 && !now; i++) {
      try {
        now = fs.readFileSync(file, "utf8")
      } catch {
        await sleep(5)
      }
    }
    if (!now.includes(mark)) lost++
    await wait()
  }
  console.log(`RESULT ${n} saves outside, ${lost} lost`)
}
process.exit(0)
