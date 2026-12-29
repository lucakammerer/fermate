import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { importApkg } from "@fermate/anki"
import * as core from "@fermate/core"
import { Vault, applyPlan, linkMention, preview, unlinked } from "@fermate/core/node"
import { IMPORTERS } from "@fermate/importers"
import { it } from "vitest"
import { renderHit, renderNote } from "../../../../apps/web/src/lib/render"
import { apkg } from "./apkg"

const any = core as unknown as Record<string, ((...a: unknown[]) => unknown) | undefined>
const bytes = (s: string) => new TextEncoder().encode(s)
const one = (kind: string, path: string) => (s: string) => IMPORTERS[kind](new Map([[path, bytes(s)]]))
const functions: Record<string, (s: string) => unknown> = {
  parseCards: (s) => core.parseCards("n.md", s),
  parseNote: (s) => core.parseNote("n.md", s),
  maskUnlinkable: (s) => (any.literal ? any.maskUnlinkable!(s) : any.maskUnlinkable!(core.maskInline(s))),
  ...(any.literal ? { literal: (s: string) => any.literal!(s) } : {}),
  ...(any.headingAt ? { headingAt: (s: string) => any.headingAt!(core.parseBlocks(`# ${s}`), s) } : {}),
  renderHit: (s) => renderHit(s.slice(0, 4000)),
  notion: one("notion", "P.md"),
  logseq: one("logseq", "pages/P.md"),
  "remnote text": one("remnote", "P.txt"),
}
const PIECES = ["[", "]", "(", ")", "[[", "]]", "](", "](a", "[a", "[a]", "[^", "]:", "{{", "}}", "{{c1::", "`", "``", "```", "$", "$$", "\\", "<", ">", "<a ", "<!--", "%%", "#a", "# ", "\n", "\n# ", "\n- ", "\n- a >> b", "\n  - a >> b", "\n- {{a}}", "\n- a >>>", "\n- a ;; b", " ", "     ", "\t", "a", "a ", "^a", " ^a", "::", " >> ", ">>", "http://", "www.", "@", "\"", "'", "\n\n", "\n#card", " #card", "((", "))", "{:", "a:: ", "\n| a", "\u00a0", "\ue000", "\n  id:: ", "{{cloze ", "{{embed ((", "~~~", "!", "\n> ", ":", "0", "\u0301", "\u4e2d"]
const N = 20_000
const time = (fn: () => unknown) => {
  const at = performance.now()
  try {
    fn()
  } catch (e) {
    return [performance.now() - at, String(e).slice(0, 60)] as const
  }
  return [performance.now() - at, ""] as const
}
for (const name of Object.keys(functions)) {
  it(`time of ${name}`, { timeout: 1_500_000 }, () => {
    const fn = functions[name]
    for (let i = 0; i < 30; i++) fn("- a >> b [x](y) `c`\n".repeat(50))
    const slow: { p: string; ms: number; error: string }[] = []
    const errors = new Set<string>()
    const at = performance.now()
    const patterns = [...PIECES.flatMap((a) => ["", ...PIECES].map((b) => [a, b])), ...PIECES.flatMap((a) => PIECES.map((b) => [a, b, "once"]))]
    // Another order, so that a part of them is a sample of all.
    let seed = 7
    for (let i = patterns.length - 1; i > 0; i--) {
      seed = (seed * 48271) % 2147483647
      const j = seed % (i + 1)
      ;[patterns[i], patterns[j]] = [patterns[j], patterns[i]]
    }
    let done = 0
    for (const [a, b, once] of patterns) {
      if (performance.now() - at > 300_000) break
      done++
      const s = once ? a + b.repeat(N / b.length) : (a + b).repeat(N / (a.length + b.length))
      const [ms, error] = time(() => fn(s))
      if (error) errors.add(error)
      slow.push({ p: JSON.stringify([a, b, once ?? ""]), ms, error })
    }
    slow.sort((x, y) => y.ms - x.ms)
    console.log(`##### ${name}: ${done} of ${patterns.length} patterns of ${N} letters\n${slow.slice(0, 8).map((x) => `${x.ms.toFixed(0)} ms ${x.p} ${x.error}`).join("\n")}\nerrors: ${[...errors].join(" | ")}`)
    // Whether the slowest grow faster than their length.
    for (const { p } of slow.slice(0, 3)) {
      const [a, b, once] = JSON.parse(p) as string[]
      const of = (n: number) => (once ? a + b.repeat(n / b.length) : (a + b).repeat(n / (a.length + b.length)))
      console.log(`growth ${p}: ${[N, 2 * N, 4 * N].map((n) => time(() => fn(of(n)))[0].toFixed(0)).join(" -> ")} ms`)
    }
  })
}

it("large notes", { timeout: 900_000 }, async () => {
  const cases: Record<string, (n: number) => string> = {
    "equal cards": (n) => "- a >> b\n".repeat(n),
    "equal cards in own headings": (n) => Array.from({ length: n }, (_, i) => `## h${i}\n- a >> b\n`).join(""),
    "equal cards with answers below": (n) => Array.from({ length: n }, (_, i) => `- a >>>\n  - ${i}\n`).join(""),
    "equal cards deep in lists": (n) => Array.from({ length: n / 40 }, (_, i) => `${Array.from({ length: 40 }, (_, d) => `${" ".repeat(d * 2)}- p${i} ${d}\n`).join("")}${" ".repeat(80)}- a >> b\n`).join(""),
    "clozes": (n) => "- {{a}} b {{c}}\n".repeat(n),
    "one block with clozes": (n) => `- ${"{{a}} ".repeat(n)}`,
    "different cards": (n) => Array.from({ length: n }, (_, i) => `- q${i} >> a${i}\n`).join(""),
  }
  for (const [name, make] of Object.entries(cases)) console.log(`${name}: ${[2_000, 8_000, 32_000].map((n) => time(() => core.parseCards("n.md", make(n)))[0].toFixed(0)).join(" -> ")} ms`)
  const dir = mkdtempSync(join(tmpdir(), "zz-perf-"))
  writeFileSync(join(dir, "Zelle.md"), "# Zelle\n")
  writeFileSync(join(dir, "big.md"), Array.from({ length: 20_000 }, (_, i) => `# h${i}\n\nDie Zelle ${i} [a] (b) [[c]]\n`).join(""))
  const v = await Vault.open(dir)
  console.log(`unlinked in 1 MB: ${time(() => unlinked(v, "Zelle.md"))[0].toFixed(0)} ms, preview of the last heading ${time(() => preview(v, "big#h19999"))[0].toFixed(0)} ms, of none ${time(() => preview(v, "big#nope"))[0].toFixed(0)} ms, of many names ${time(() => preview(v, `big#${"h1#".repeat(2000)}`))[0].toFixed(0)} ms`)
  let at = performance.now()
  await linkMention(v, "big.md", 2, "Zelle.md")
  console.log(`linkMention ${(performance.now() - at).toFixed(0)} ms`)
  at = performance.now()
  writeFileSync(join(dir, "eq.md"), "- a >> b\n".repeat(8000))
  v.sync()
  const keys = v.cards().filter((c) => c.path === "eq.md").slice(0, 5)
  for (const c of keys) await v.grade(c.key, 3)
  console.log(`5 grades among 8000 equal cards ${(performance.now() - at).toFixed(0)} ms`)
  await v.close()
  rmSync(dir, { recursive: true, force: true })
  console.log(`renderNote of 40000 letters ${time(() => renderNote("- a >> b [x](y) `c`\n".repeat(2000)))[0].toFixed(0)} ms`)
})

it("large exports", { timeout: 900_000 }, async () => {
  const mb = () => (process.memoryUsage().rss / 1e6).toFixed(0)
  const id = (i: number) => i.toString(16).padStart(32, "0")
  for (const n of [2_000, 8_000]) {
    const pages = new Map(Array.from({ length: n }, (_, i) => [`Untitled ${id(i)}.md`, bytes(`# Untitled\n\ntext ${i} [x](Untitled%20${id((i * 7) % n)}.md)\n`)]))
    console.log(`notion, ${n} pages called Untitled: ${time(() => IMPORTERS.notion(pages))[0].toFixed(0)} ms`)
    const graph = new Map(Array.from({ length: n }, (_, i) => [`pages/P${i}.md`, bytes(`- a #card\n  id:: 11111111-1111-4111-8111-${i.toString(16).padStart(12, "0")}\n\t- b\n- [[P${(i * 7) % n}]] ((11111111-1111-4111-8111-${((i * 5) % n).toString(16).padStart(12, "0")}))\n`)]))
    console.log(`logseq, ${n} pages: ${time(() => IMPORTERS.logseq(graph))[0].toFixed(0)} ms`)
    const docs = Array.from({ length: n * 5 }, (_, i) => ({ _id: `r${i}`, key: [`k${i}`, { i: "q", _id: `r${(i * 3) % (n * 5)}` }], value: ["v"], parent: i ? `r${Math.floor((i - 1) / 8)}` : null, children: Array.from({ length: 8 }, (_, j) => i * 8 + j + 1).filter((j) => j < n * 5).map((j) => `r${j}`) }))
    console.log(`remnote, ${n * 5} rems: ${time(() => one("remnote", "r.json")(JSON.stringify({ docs })))[0].toFixed(0)} ms`)
  }
  const deep = Array.from({ length: 20_000 }, (_, i) => ({ _id: `r${i}`, key: [`k${i}`], parent: i ? `r${i - 1}` : null, children: i < 19_999 ? [`r${i + 1}`] : [] }))
  console.log(`remnote, 20000 rems below each other: ${time(() => one("remnote", "r.json")(JSON.stringify({ docs: deep }))).join(" ms ")}`)
  const signs = "std::a b>>c ".repeat(20_000)
  console.log(`remnote, a text with 40000 signs: ${time(() => one("remnote", "r.json")(JSON.stringify({ docs: [{ _id: "a", key: ["A"], children: ["b"] }, { _id: "b", key: [signs], parent: "a" }] })))[0].toFixed(0)} ms`)
  for (const n of [10_000, 40_000]) {
    const file = apkg(Array.from({ length: n }, (_, i) => ({ id: 1000 + i, model: "Vocabulary", fields: [`w${i}<br>x`, `[sound:a${i}.mp3]`, `<b>m${i}</b> \\(x\\)`, "std::move"], ords: [0, 1], tags: "a::b" })))
    const at = performance.now()
    const plan = importApkg(file)
    console.log(`apkg, ${n} notes: ${(performance.now() - at).toFixed(0)} ms, ${mb()} MB, ${plan.reviews.length} reviews`)
    if (n > 10_000) continue
    const dir = mkdtempSync(join(tmpdir(), "zz-perf-"))
    const v = await Vault.open(dir)
    const b = performance.now()
    applyPlan(v, plan)
    console.log(`   applied in ${(performance.now() - b).toFixed(0)} ms, ${v.cards().length} cards`)
    await v.close()
    rmSync(dir, { recursive: true, force: true })
  }
  for (const [name, html] of Object.entries({ "open tags": "<b>".repeat(20_000), "open code": "<code>".repeat(10_000), "open clozes": "{{c1::".repeat(10_000), "closed clozes": "{{c1::a}}".repeat(8_000), "open comments": "<!--".repeat(15_000), "open formulas": "\\(".repeat(30_000), "spaces": `<b>${" ".repeat(60_000)}x`, "bold spaces": `<b>${"&nbsp; ".repeat(10_000)}x</b>`, "less than": "<".repeat(60_000), "links": "<a href=x>".repeat(6_000), "signs": "a::b ".repeat(12_000), "deep clozes": `${"{{c1::".repeat(8_000)}${"}}".repeat(8_000)}`, "lines": " \n".repeat(30_000), "images": "<img src=x>".repeat(5_000), "clozes in a formula": `\\(${"{{c1::a}}".repeat(6_000)}\\)`, "cells": "</td><td>".repeat(6_000) })) {
    const file = apkg([{ id: 5, model: "Cloze", fields: [html, html], ords: [0] }, { id: 6, model: "Basic", fields: [html, html], ords: [0] }])
    console.log(`apkg field of ${html.length}, ${name}: ${time(() => importApkg(file)).map((x) => (typeof x === "number" ? x.toFixed(0) : x)).join(" ms ")}`)
  }
})
