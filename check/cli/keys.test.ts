import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Card, parseCards } from "@fermate/core"
import { Vault } from "@fermate/core/node"
import { it } from "vitest"
import { type Rng, Tally, rng } from "./util"

interface Line {
  uid: number
  text: string
}
let uid = 0
const line = (text: string): Line => ({ uid: ++uid, text })
const HEADS = ["# A", "# B", "## A", "## B", "## C", "### A"]
const ITEMS = ["- x >> y", "- x >> y", "- x >> y", "- x :: y", "- x <> y", "- {{x}} z", "- x ;; y", "- m", "- n", "- p >>>\n  - 1", "- p >>>\n  - 2", "- p >>>\n  - 1\n  - 2", "- p >>1.\n  - 1"]
function generated(r: Rng): Line[] {
  const out: Line[] = []
  const n = 3 + r.int(8)
  let depth = 0
  for (let i = 0; i < n; i++) {
    if (r.chance(0.35)) {
      out.push(line(r.pick(HEADS)))
      depth = 0
      continue
    }
    const item = r.pick(ITEMS)
    depth = Math.min(depth, r.int(3))
    out.push(line(item.split("\n").map((l) => "  ".repeat(depth) + l).join("\n")))
    depth++
  }
  return out
}
function edited(r: Rng, lines: Line[]): Line[] {
  const out = [...lines]
  const at = r.int(out.length)
  switch (r.int(6)) {
    case 0: {
      const [x] = out.splice(at, 1)
      out.splice(r.int(out.length + 1), 0, x)
      break
    }
    case 1:
      out.splice(at, 1)
      break
    case 2:
      out.splice(r.int(out.length + 1), 0, line(out[at].text.replace(/ \^\S+/g, "")))
      break
    case 3:
      out[at] = { uid: out[at].uid, text: out[at].text.replace(/[xmnp12AB](?!.*[xmnp12AB])/, r.pick(["x", "m", "1", "A", "B", "q"])) }
      break
    case 4: {
      // Sections change places.
      const starts = out.flatMap((l, i) => (l.text.startsWith("# ") ? [i] : []))
      if (starts.length > 1) {
        const parts = starts.map((s, i) => out.slice(s, starts[i + 1]))
        const first = out.slice(0, starts[0])
        parts.push(parts.shift()!)
        return [...first, ...parts.flat()]
      }
      break
    }
    case 5: {
      const b = r.int(out.length)
      ;[out[at], out[b]] = [out[b], out[at]]
    }
  }
  return out.length ? out : lines
}
const source = (lines: Line[]) => `${lines.map((l) => l.text).join("\n")}\n`
function uidOf(lines: Line[], at: number): number {
  let n = 0
  for (const l of lines) {
    n += l.text.split("\n").length
    if (at < n) return l.uid
  }
  return -1
}
const looks = (c: Card) => JSON.stringify([c.front, c.back, c.context])

it("keys after an edit", { timeout: 600_000 }, () => {
  const tally = new Tally()
  for (let seed = 1; seed <= 150_000; seed++) {
    const r = rng(seed)
    const before = generated(r)
    const after = edited(r, before)
    const [a, b] = [source(before), source(after)]
    const old = new Map(parseCards("n.md", a).map((c) => [c.key, c]))
    if (old.size !== parseCards("n.md", a).length) tally.add("two cards with one key", a)
    for (const c of parseCards("n.md", b)) {
      const was = old.get(c.key)
      if (!was) continue
      tally.add("key kept")
      if (uidOf(before, was.line) === uidOf(after, c.line)) continue
      if (was.front !== c.front || was.back !== c.back) tally.add("WRONG card, other question or answer", { a, b, was: looks(was), now: looks(c) })
      else if (was.context !== c.context) tally.add("WRONG card, other context", { a, b, was: looks(was), now: looks(c) })
      else tally.add("other card that looks the same")
    }
  }
  tally.print("keys of a note before and after an edit")
})

it("grades with keys from before", { timeout: 600_000 }, async () => {
  const tally = new Tally()
  for (let seed = 1; seed <= 400; seed++) {
    const r = rng(seed + 1_000_000)
    const dir = mkdtempSync(join(tmpdir(), "zz-keys-"))
    let lines = generated(r)
    const write = () => writeFileSync(join(dir, "n.md"), source(lines))
    /** The file has ids now that the lines do not have yet. */
    const read = () => {
      const rows = readFileSync(join(dir, "n.md"), "utf8").split("\n")
      lines = lines.map((l) => ({ uid: l.uid, text: rows.splice(0, l.text.split("\n").length).join("\n") }))
    }
    write()
    const vaults = [await Vault.open(dir), await Vault.open(dir)]
    const story: string[] = [source(lines)]
    type Shown = { card: Card; uid: number; reps: number }
    const queue: Shown[] = []
    const show = (v: Vault) => {
      for (const c of v.cards()) queue.push({ card: c, uid: uidOf(lines, c.line), reps: v.state(c.key)?.card.reps ?? 0 })
    }
    show(vaults[0])
    try {
      for (let step = 0; step < 14 && queue.length; step++) {
        const v = r.pick(vaults)
        v.sync()
        if (r.chance(0.35)) {
          lines = edited(r, lines)
          write()
          story.push(source(lines))
          continue
        }
        if (r.chance(0.2)) {
          show(v)
          continue
        }
        const shown = r.pick(queue)
        const now = v.cardByKey(shown.card.key)
        let key: string
        try {
          key = (await v.grade(shown.card.key, 3)).key
        } catch (e) {
          tally.add(`refused, ${(e as Error).constructor.name}`)
          if (now && !["NotFoundError", "ConflictError", "GradedError"].includes((e as Error).constructor.name)) tally.add("ERROR", String(e))
          continue
        }
        read()
        const card = parseCards("n.md", source(lines)).find((c) => c.key === key)
        if (!card) {
          tally.add("LOST: the graded card is not in the note", { story, key })
          continue
        }
        story.push(`graded ${shown.card.key} -> ${key}`)
        if (uidOf(lines, card.line) === shown.uid) tally.add("right card")
        else if (card.front !== shown.card.front || card.back !== shown.card.back) tally.add("WRONG card, other question or answer", { story, shown: looks(shown.card), now: looks(card) })
        else if (card.context !== shown.card.context) tally.add("WRONG card, other context", { story, shown: looks(shown.card), now: looks(card) })
        else tally.add("other card that looks the same")
      }
    } finally {
      for (const v of vaults) await v.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
  tally.print("grades in two programs with keys from before edits")
})

it("a note that is no Unicode, and renamed notes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zz-keys-"))
  writeFileSync(join(dir, "latin.md"), Buffer.from("- gr\xf6\xdfe >> y\n", "latin1"))
  writeFileSync(join(dir, "a.md"), "- x >> y\n- u >> v\n")
  const v = await Vault.open(dir)
  try {
    const latin = v.cards().find((c) => c.path === "latin.md")!
    console.log("##### not Unicode:", await v.grade(latin.key, 3).then((c) => c.key, (e) => String(e)))
    const [x, u] = v.cards().filter((c) => c.path === "a.md")
    await v.grade(x.key, 3)
    await v.rename("a.md", "b.md")
    for (const c of [x, u]) console.log("##### renamed since:", c.front, await v.grade(c.key, 3).then((d) => `${d.key} ${d.path} reps ${d.reps}`, (e) => String(e)))
    const id = v.reviewEntries().at(-1)!.id
    console.log("##### undo:", JSON.stringify(v.undo(id)), v.cards().map((c) => `${c.front} ${v.state(c.key)?.card.reps ?? 0}`).join(", "))
  } finally {
    await v.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
