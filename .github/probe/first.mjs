// Lets e2e.mjs tell only the lines of the first picture that change.
import { readFileSync, writeFileSync } from "node:fs"
const s = readFileSync("scripts/e2e.mjs", "utf8")
const whole = "JSON.stringify([first, last])"
if (!s.includes(whole)) throw new Error(whole)
writeFileSync("scripts/e2e.mjs", s.replace(whole, () => 'JSON.stringify([[first, last], [last, first]].map(([a, b]) => a.split("\\n").filter((l) => !b.split("\\n").includes(l))))'))
