import { existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
const [dir] = process.argv.slice(2)
let running = true
process.stdin.on("data", () => (running = false))
console.log("running")
for (let i = 0; running && i < 2500; i++) {
  for (let n = 0; running && !existsSync(join(dir, `s${i}.md`)) && !existsSync(join(dir, `t${i}.md`)); n++) if (n % 50 === 0) await new Promise((r) => setImmediate(r))
  // A rename takes about a millisecond.
  const until = performance.now() + Math.random() * 3
  while (performance.now() < until);
  try {
    writeFileSync(join(dir, `t${i}.md`), `- theirs ${i}\n`, { flag: "wx" })
    console.log(`- theirs ${i}`)
  } catch {}
}
process.exit(0)
