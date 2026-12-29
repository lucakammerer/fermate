import { editors, launch, paste, show, state } from "./lib.mjs"

const shard = Number(process.argv[2])
const until = Date.now() + Number(process.env.SECONDS_EACH ?? 75) * 1000
let seed = 1000 * shard + 7
const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff), seed / 0x7fffffff)
const int = (n) => Math.floor(rnd() * n)
const one = (list) => list[int(list.length)]

const LINES = ["alpha beta", "Übung für Größe", "", "- one", "- two words", "  - child", "    - deep", "- [ ] task", "- [x] done", "1. first", "2. second", "   - in number", "> quote", "> - in quote", "```\n- code\nx = 1\n```", "$$\na + b\n$$", "| A | B |\n| --- | --- |\n| c | d |", "## Head", "- Q >> A ^g-abc123", "- mit [[Goal]] drin", "* star", "\t- tab", "- ", "- [ ] ", "  - ", "1) paren", "- " + "long words in one item ".repeat(9).trim()]
const CLIPS = ["wort", "- a\n- b", "- a\n  - b\n- c", "1. a\n2. b", "  - x\n  - y", "- [x] fertig\n- [ ] offen", "zwei\nzeilen", "- a\r\n- b", "24. Dezember", "```\n- code\n```", "- a\n\nText\n\n- b"]
const TEXT = ["x", "ä", "ß ", "Wort ", "- ", "1. ", "**", "(", "`", ">", " >> ", "[", "'"]
const NAV = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Shift+Home", "Shift+End", "Shift+ArrowLeft", "Shift+ArrowDown"]
const KEYS = [...NAV, "Home", "Home", "Delete", "Delete", "Delete", "Backspace", "Backspace", "Enter", "Enter", "Enter", "Tab", "Shift+Tab", "Alt+ArrowUp", "Alt+ArrowDown", "Mod+z", "Mod+y", "Mod+Backspace", "Mod+Delete", "Mod+ArrowLeft"]

const isAllowed = (op, from, to, old) => {
  const [[a, h]] = from.sel
  if (op === "Home") return to.doc === from.doc
  if (op === "Shift+Home") return to.doc === from.doc && to.sel[0][0] === a
  if (op === "Delete" && a === h) {
    // Only the line break, white space and one marker may go.
    const cut = from.doc.length - to.doc.length
    return cut >= 0 && /^\n\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?$/.test(from.doc.slice(h, h + cut)) && to.doc === from.doc.slice(0, h) + from.doc.slice(h + cut)
  }
  if (op === "paste") return words(to.doc) === words(old.doc)
  if (op === "Enter") return words(to.doc) === words(from.doc)
  return false
}
/** All letters and digits outside of a marker. */
const words = (s) => s.replace(/^(\s*(?:>\s*)*)(?:[-*+]|\d+[.)])(?=\s|$)(?:\s+\[[ xX]\](?=\s|$))?/gm, "$1").replace(/\s+/g, "")

const found = new Map()
const note = (kind, line) => {
  const list = found.get(kind) ?? []
  found.set(kind, list)
  list.push(line)
}
const browser = await launch()
const pages = await editors(browser)
const both = async (fn) => Object.fromEntries(await Promise.all(Object.entries(pages).map(async ([k, p]) => [k, await fn(p)])))
let cases = 0
let steps = 0
while (Date.now() < until) {
  cases++
  const start = `${rnd() < 0.3 ? "---\ntitle: T\n---\n" : ""}# Titel\n\n${Array.from({ length: 2 + int(8) }, () => one(LINES)).join("\n")}`
  const top = start.indexOf("# Titel\n\n") + 9
  const at = top + int(start.length - top + 1)
  const ranges = [[at, at]]
  await both((p) => p.evaluate(([t, r]) => window.mount(t, r), [start, ranges]))
  let before = await both(state)
  const trail = []
  let isSame = true
  for (let i = 0; i < 14; i++) {
    const r = rnd()
    const op = r < 0.2 ? { type: one(TEXT) } : r < 0.32 ? { paste: one(CLIPS) } : { key: one(KEYS) }
    const name = op.key ?? (op.type ? `type ${JSON.stringify(op.type)}` : `paste ${JSON.stringify(op.paste)}`)
    trail.push(name)
    await both((p) => (op.key ? p.keyboard.press(op.key.replace("Mod", p.mod)) : op.type ? p.keyboard.insertText(op.type) : paste(p, op.paste)))
    steps++
    const after = await both(state)
    for (const e of after.new.errors) note("error in the page", `${e} after ${trail.join(", ")}`)
    if (after.new.errors.length) break
    if (op.key && NAV.includes(op.key) && after.new.doc !== before.new.doc) note("a key that only moves changed text", `${op.key} ${show(before.new)} -> ${show(after.new)}`)
    if (after.new.doc !== after.old.doc || JSON.stringify(after.new.sel) !== JSON.stringify(after.old.sel)) {
      const ok = isAllowed(op.paste ? "paste" : op.key, before.new, after.new, after.old)
      const letters = (d) => d.replace(/[^\p{L}\p{N}]/gu, "")
      const [lost, had] = [letters(after.new.doc), letters(after.old.doc)]
      const kind = op.paste ? `${lost === had ? "meant, no letter or digit lost:" : `LOST ${had.length - lost.length} characters:`} paste ${JSON.stringify(op.paste)}` : `${ok ? "meant" : "OPEN "} ${op.paste ? "paste" : op.type ? "type" : op.key}${before.new.sel.length > 1 ? " with two cursors" : ""}`
      note(kind, `${name} after ${trail.slice(0, -1).join(", ") || "nothing"}\n      ${show(before.new)}\n  old ${show(after.old)}\n  new ${show(after.new)}`)
      isSame = false
      // Goes on with the new one alone, to see whether undo takes it back.
      if (after.new.doc !== before.new.doc) {
        await both((p) => p.evaluate(() => window.undo()))
        const back = await state(pages.new)
        const was = await state(pages.old)
        if (back.doc !== was.doc) note(`undo of ${op.key ?? "paste"} is not the same as before`, `old ${show(was)} `+`${show(before.new)} -> ${show(after.new)} -> ${show(back)}`)
        await pages.new.evaluate(() => window.redo())
      }
      break
    }
    before = after
  }
  const end = await state(pages.new)
  await pages.new.evaluate(() => { for (let i = 0; i < 200 && window.undo(); i++); })
  const back = await state(pages.new)
  if (back.doc !== start) note("undo does not lead back to the start", `${JSON.stringify(start)} ${trail.join(", ")} -> ${JSON.stringify(back.doc)}`)
  await pages.new.evaluate(() => { for (let i = 0; i < 200 && window.redo(); i++); })
  const again = await state(pages.new)
  if (isSame && !trail.some((x) => /^Mod.(z|y)/.test(x)) && again.doc !== end.doc) note("redo does not lead back to the end", `${JSON.stringify(end.doc)} -> ${JSON.stringify(again.doc)}`)
}
console.log(`== ${process.env.BROWSER} ${shard}: ${cases} notes, ${steps} steps`)
for (const [kind, list] of [...found].sort()) {
  console.log(`## ${kind}: ${list.length}`)
  for (const l of list.slice(0, /meant|OPEN/.test(kind) ? 1 : 2)) console.log(`   ${l}`)
}
await browser.close()
