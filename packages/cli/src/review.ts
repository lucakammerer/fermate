import { emitKeypressEvents } from "node:readline"
import type { DueCard, Grade4 } from "@gyrus/core"
import type { Vault } from "@gyrus/core/node"

const plain = (s: string) =>
  s
    .replace(/<mark class="cloze">\[…\]<\/mark>/g, "\x1b[38;5;202m[…]\x1b[0m")
    .replace(/<mark class="cloze">(.*?)<\/mark>/g, "\x1b[38;5;202m$1\x1b[0m")
    .replace(/<[^>]+>/g, "")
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
  let done = 0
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
        if (vault.undo()) done = Math.max(0, done - 1)
        continue
      }
      console.log(`\n${plain(card.back)}\n`)
      const labels = ["again", "hard", "good", "easy"]
      console.log(dim(labels.map((l, i) => `${i + 1} ${l} ${interval(card.intervals[(i + 1) as Grade4])}`).join("   ")))
      do k = await key()
      while (!["1", "2", "3", "4", " ", "q"].includes(k))
      if (k === "q") break
      await vault.grade(card.key, (k === " " ? 3 : Number(k)) as Grade4, { src: "cli" })
      done++
    }
  } finally {
    process.stdin.setRawMode(false)
    process.stdin.pause()
  }
  console.log(`\n${done} cards reviewed, ${vault.queue({ course }).length} left.`)
  return done
}
