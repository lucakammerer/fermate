import { intervals } from "../apps/web/src/lib/interval"
import { interval } from "../apps/web/src/lib/old-interval"

const t = (key: string, vars?: { n: string | number }) => `${key} ${vars?.n ?? ""}`
const now = Date.now()
Date.now = () => now
let wrong = 0
for (let i = 0; i < 300_000; i++) {
  const span = 10 ** (Math.random() * 7)
  const isos = [1, 2, 3, 4].map(() => new Date(now + (Math.random() * 1.05 - 0.05) * span * 60_000).toISOString())
  for (const locale of ["de-DE", "en-GB"]) {
    const inDays = new Set(isos.map((iso) => interval(t, locale, iso))).size < 4
    const old = isos.map((iso) => interval(t, locale, iso, inDays))
    const next = intervals(t as never, locale, isos.map((iso) => new Date(iso)))
    if (old.join() !== next.join() && wrong++ < 5) console.log("DIFFERENT", isos, old, next)
  }
}
console.log("INTERVAL different:", wrong, "of 600000")
