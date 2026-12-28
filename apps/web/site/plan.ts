import { type Course, type Grade4, type Review, applyReview, dayKey, dueQueue, endOfDay, hashString, retrievability, scheduleOpts, studyPlan } from "@fermate/core"

const CARDS = 300
const MINUTE = 60_000

/** Goes through a course day by day until its exam, with the queue and the scheduler of the app. */
export function planUntil(days: number, today: Date) {
  const exam = new Date(today.getFullYear(), today.getMonth(), today.getDate() + days)
  const course: Course = { id: "course", path: "course/course.md", title: "", exam: dayKey(exam), examMode: true, retention: 0.9 }
  const cards = Array.from({ length: CARDS }, (_, i) => ({ key: `${i}`, course: course.id }) as Parameters<typeof dueQueue>[0][number])
  const states: Parameters<typeof applyReview>[0] = new Map()
  const perDay = studyPlan(cards, states, [course], today).courses[0].newPerDay

  const counts = Array.from({ length: days }, (_, day) => {
    const seen = new Set<string>()
    let at = new Date(today.getFullYear(), today.getMonth(), today.getDate() + day, 9)
    const end = endOfDay(at)
    while (at < end) {
      const queue = dueQueue(cards, states, [course], at)
      if (!queue.length) break
      for (const { key } of queue) {
        seen.add(key)
        const before = states.get(key)
        const lucky = parseInt(hashString(`${key} ${before?.history.length ?? 0}`), 36) % 1000 / 1000
        const rating: Grade4 = lucky < (before ? retrievability(before.card, at) : 0.9) ? 3 : 1
        const review: Review = { id: `${key} ${at.getTime()}`, key, rating, ts: at.toISOString() }
        applyReview(states, review, scheduleOpts(course))
      }
      at = new Date(at.getTime() + 11 * MINUTE)
    }
    return seen.size
  })
  return { exam, perDay, counts, learned: states.size }
}
