import { type Course, scheduleOpts } from "../course"
import { type FsrsCard, type Grade4, type Review, nextCard, retrievability } from "../schedule"
import { dayKey } from "../stats"
import type { Vault } from "./vault"

/** The days until the exams of the courses, in the order of their folders. */
const EXAMS = [21, 49]
const DAYS = 40

/** Makes a vault look as if someone had studied with it for the last weeks: exams ahead of `now`, and most cards with reviews before it. */
export async function addDemoHistory(vault: Vault, now = new Date()): Promise<number> {
  const day = (days: number, minutes = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 0, minutes)
  for (const [i, c] of vault.courses.entries()) await vault.updateFrontmatter(c.path, { exam: dayKey(day(EXAMS[i] ?? 60)) })
  for (const path of new Set(vault.cards().map((c) => c.path))) {
    await vault.ensureIds(path, vault.cards().filter((c) => c.path === path && !c.blockId).map((c) => c.tempId))
  }

  let seed = 42
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const reviews: Review[] = []
  const study = (key: string, first: number, until: number, course: Course) => {
    let card: FsrsCard | undefined
    for (let d = first; d < until; d++) {
      const at = day(d, 9 * 60 + Math.floor(random() * 660))
      if ((card && card.due > at) || (card && random() < 0.12)) continue
      const known = card ? retrievability(card, at) : 0.6
      const luck = random()
      const rating: Grade4 = luck > known ? 1 : luck > known * 0.88 ? 2 : luck < known * 0.12 ? 4 : 3
      card = nextCard(card, rating, at, scheduleOpts(course))
      reviews.push({ id: `demo${reviews.length.toString(36)}`, key, rating, ts: at.toISOString(), ms: 2500 + Math.floor(random() * 9000), src: "demo" })
    }
  }
  for (const course of vault.courses) {
    const cards = vault.cards().filter((c) => c.course === course.id)
    // The last cards of each course are still new. A third of the others was left for a week, so that something is due on every day.
    cards.forEach(({ key }, i) => study(key, Math.floor((i / cards.length) * (DAYS + 5)) - DAYS, i % 3 ? 0 : -7, course))
  }
  return vault.importReviews(reviews.sort((a, b) => a.ts.localeCompare(b.ts)))
}
