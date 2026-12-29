// Lets e2e-save.mjs tell more about what WebKit cannot load.
import { readFileSync, writeFileSync } from "node:fs"
let s = readFileSync("scripts/e2e-save.mjs", "utf8")
const swap = (a, b) => {
  if (!s.includes(a)) throw new Error(a)
  s = s.replaceAll(a, () => b)
}
swap("|: Cannot load \\.)$/", ")$/")
swap("const keepErrors = (tab, name) =>\n", `const keepErrors = (tab, name) => {
  const log = []
  const note = (t) => log.push(\`\${Date.now() % 1000000} \${t}\`)
  tab.on("request", (r) => note(\`> \${r.method()} \${r.url().slice(21, 90)}\`))
  tab.on("requestfailed", (r) => note(\`x \${r.method()} \${r.url().slice(21, 90)} \${r.failure()?.errorText}\`))
  tab.on("response", (r) => note(\`< \${r.status()} \${r.url().slice(21, 90)} \${r.fromServiceWorker()}\`))
  tab.on("framenavigated", () => note("NAVIGATED"))
  tab.on("close", () => note("CLOSED"))
  tab.on("console", (m) => note(\`console \${m.text()} \${JSON.stringify(m.location())}\`))
  tab.on("pageerror", (e) => {
    if (!/Cannot load/.test(e.message + e.name)) return
    note("ERROR " + JSON.stringify([e.name, e.message, e.stack]))
    const at = log.length
    setTimeout(() => {
      console.log("DIAG at", tab.url())
      for (const l of log.slice(Math.max(0, at - 30), at + 8)) console.log("DIAG", l)
    }, 700)
  })
`)
swap("failures.push(`${name}: a page says ${text}`)\n  })\n", "failures.push(`${name}: a page says ${text}`)\n  })\n}\n")
if (process.argv[2] === "no-watch") {
  swap("    await watch(tab)\n", "")
  swap("    await connected(tab)\n", "")
}
writeFileSync("scripts/e2e-save.mjs", s)
