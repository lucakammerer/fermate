// Makes e2e.mjs as it was before it waited for the connection, and lets it tell more.
import { readFileSync, writeFileSync } from "node:fs"
let s = readFileSync("scripts/e2e.mjs", "utf8")
const swap = (a, b) => {
  if (!s.includes(a)) throw new Error(a)
  s = s.replaceAll(a, () => b)
}
swap("await connected(tab)", "")
swap("  await watch(tab)\n", `  await watch(tab)
  tab.log = []
  const note = (t) => tab.log.push(\`\${Date.now() % 1000000} \${t}\`)
  tab.note = note
  tab.on("request", (r) => /api\\/(file|events)/.test(r.url()) && note(\`> \${r.method()} \${r.url().slice(21)} \${r.postData() ?? ""}\`))
  tab.on("requestfailed", (r) => /api\\/(file|events)/.test(r.url()) && note(\`x \${r.method()} \${r.url().slice(21)} \${r.failure()?.errorText}\`))
  tab.on("response", (r) => /api\\/(file|events)/.test(r.url()) && note(\`< \${r.status()} \${r.request().method()} \${r.url().slice(21)}\`))
`)
swap("    await leave()\n", `    tab.note?.("LEAVE " + word)
    await leave()
    tab.note?.("LEFT")
`)
const seen = "    check(await until(() => new RegExp(part"
swap(seen, `    const good = () => new RegExp(part === "title" ? \`^# Note \${word}$\` : \`^start.* \${word}$\`, "m").test(read("Leaving.md"))
    if (!(await until(good))) {
      console.log("DIAG file", JSON.stringify(read("Leaving.md")))
      for (const l of tab.log.slice(-40)) console.log("DIAG", JSON.stringify(l))
      if (!tab.isClosed()) console.log("DIAG page", JSON.stringify(await tab.evaluate(() => [document.querySelector("main").innerText, { ...localStorage }])))
      await new Promise((r) => setTimeout(r, 15000))
      console.log("DIAG later", JSON.stringify(read("Leaving.md")))
      process.exit(1)
    }
${seen}`)
swap("// The app has looked at the new file when this is over.", "process.exit(0)\n// The app has looked at the new file when this is over.")
writeFileSync("scripts/e2e.mjs", s)
