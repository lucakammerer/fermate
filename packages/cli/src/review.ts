import { emitKeypressEvents } from "node:readline"
import { type DueCard, type Grade4, type Review, isUndo, lastReview } from "@fermate/core"
import { ConflictError, type Vault } from "@fermate/core/node"

const plain = (s: string) => s.replace(/<mark class="cloze">([\s\S]*?)<\/mark>/g, "\x1b[38;5;202m$1\x1b[0m")
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`

function interval(iso: string): string {
  const m = Math.max(1, Math.round((new Date(iso).getTime() - Date.now()) / 60_000))
  if (m < 60) return `${m}m`
  if (m < 1440) return `${Math.round(m / 60)}h`
  return `${Math.round(m / 1440)}d`
}

function key(): Promise<string> {
  return new Promise((resolve) => process.stdin.once("keypress", (str: string | undefined, k: { name?: string; ctrl?: boolean }) => resolve(k.ctrl && k.name === "c" ? "q" : (str ?? k.name ?? ""))))
}

export async function reviewTerminal(vault: Vault, course?: string): Promise<number> {
  if (!process.stdin.isTTY) {
    console.log(`${vault.queue({ course }).length} cards due. Run in a terminal to review.`)
    return 0
  }
  emitKeypressEvents(process.stdin)
  process.stdin.setRawMode(true)
  const done: string[] = []
  try {
    for (;;) {
      const card: DueCard | undefined = vault.due({ course, limit: 1 })[0]
      if (!card) break
      console.log(`\n${dim(card.context)}`)
      console.log(bold(plain(card.front)))
      console.log(dim("space reveal · u undo · q quit"))
      let k = await key()
      if (k === "q") break
      if (k === "u") {
        const last = lastReview(vault.reviewEntries())
        if (last && last.id === done.at(-1)) {
          // By its id, as another program may have added a review that is not read yet.
          await vault.undo(last.id)
          done.pop()
        } else console.log(dim("nothing to undo, the last review is not from this session"))
        continue
      }
      console.log(`\n${plain(card.back)}\n`)
      const labels = ["again", "hard", "good", "easy"]
      console.log(dim(labels.map((l, i) => `${i + 1} ${l} ${interval(card.intervals[(i + 1) as Grade4])}`).join("   ")))
      do k = await key()
      while (!["1", "2", "3", "4", " ", "q"].includes(k))
      if (k === "q") break
      try {
        const { key: graded } = await vault.grade(card.key, (k === " " ? 3 : Number(k)) as Grade4, { src: "cli" })
        const review = vault.reviewEntries().findLast((e): e is Review => !isUndo(e) && e.key === graded)
        if (review) done.push(review.id)
      } catch (e) {
        // Another program is writing the note, so the card comes again.
        if (!(e instanceof ConflictError)) throw e
        console.log(dim(e.message))
      }
    }
  } finally {
    process.stdin.setRawMode(false)
    process.stdin.pause()
  }
  console.log(`\n${done.length} cards reviewed, ${vault.queue({ course }).length} left.`)
  return done.length
}
