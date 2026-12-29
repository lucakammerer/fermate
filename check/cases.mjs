import { setTimeout as sleep } from "node:timers/promises"
import { editors, launch, parse, paste, show, state } from "./lib.mjs"

const key = (...keys) => async (p) => { for (const k of keys) await p.keyboard.press(k.replace("Mod", p.mod)) }
const clip = (text) => (p) => paste(p, text)
const menu = async (p) => { await p.waitForSelector(".cm-tooltip-autocomplete li", { timeout: 3000 }); await sleep(150) }
const pick = (text) => async (p) => { await p.keyboard.type(text); await menu(p); await p.keyboard.press("Enter"); await sleep(50) }
const T = "# T\n\n"
/** Name, text with bars, what is done, the text that one expects, or nothing if it is only shown. */
const cases = [
  ["paste a date into an empty bullet", "- |", clip("24. Dezember"), "- 24. Dezember"],
  ["paste a date into an empty task", "- [ ] |", clip("3. Oktober, Abgabe"), "- [ ] 3. Oktober, Abgabe"],
  ["paste a date over the words of an item", "- |24. Dezember|", clip("31. Dezember"), "- 31. Dezember"],
  ["paste a negative number", "- |", clip("- 5 Grad"), undefined],
  ["paste a numbered list into a bullet", "- |", clip("1. a\n2. b\n3. c"), undefined],
  ["paste bullets into a numbered list", "1. x\n2. |", clip("- a\n- b"), undefined],
  ["paste done tasks into an empty task", "- [ ] |", clip("- [x] a\n- [ ] b"), "- [x] a\n- [ ] b"],
  ["paste a list into code", "```\n- |\n```", clip("- a\n- b"), "```\n- - a\n- b\n```"],
  ["paste a numbered line into code", "```\n- |\n```", clip("1. a"), "```\n- 1. a\n```"],
  ["paste a list into a word", "- wo|rt", clip("- a\n- b"), "- wo- a\n- brt"],
  ["paste a list with a paragraph", "- x\n  - |", clip("- a\n\nText\n- b"), undefined],
  ["paste a list with CRLF", "  - |", clip("- a\r\n- b"), "  - a\n  - b"],
  ["paste a list with tabs", "- |", clip("\t- a\n\t\t- b\n\t- c"), "- a\n\t- b\n- c"],
  ["paste a nested piece", "- |", clip("    - a\n  - b"), undefined],
  ["paste and undo", "- |", async (p) => (await paste(p, "- a\n- b"), await key("Mod+z")(p)), "- "],
  ["Delete joins and undo", "- a|\n- [x] b", key("Delete", "Mod+z"), "- a\n- [x] b"],
  ["Delete before an item with an id", "- a|\n- b >> c ^g-abc123", key("Delete"), undefined],
  ["Delete behind an item with an id", "- a >> b| ^g-abc123\n- c", key("Delete"), undefined],
  ["Delete with ids on both", "- a >> b| ^g-abc123\n- c >> d ^g-def456", key("Delete"), undefined],
  ["Delete at the end of a paragraph", "word|\n- [x] b", key("Delete"), undefined],
  ["Delete in code", "```\na|\n- b\n```", key("Delete"), "```\na- b\n```"],
  ["Delete in a quote", "> a|\n> - b", key("Delete"), undefined],
  ["Delete in numbers", "1. a|\n2. b\n3. c", key("Delete"), undefined],
  ["Delete with children below", "- a|\n  - b\n    - c", key("Delete"), undefined],
  ["Delete before an empty line", "- a|\n\n- b", key("Delete"), "- a\n- b"],
  ["Delete with two cursors", "- a|\n- b\n- c|\n- d", key("Delete"), undefined],
  ["Delete at a fold", "- a|\n  - b\n- c", async (p) => (await p.evaluate(() => window.fold(3)), await key("Delete")(p)), undefined],
  ["Enter in an empty bullet between items", "- a\n- |\n- b", key("Enter"), undefined],
  ["Enter in an empty bullet between numbers", "1. a\n2. |\n3. b", key("Enter"), undefined],
  ["Enter in an empty bullet in a number", "1. a\n   - b\n   - |\n2. c", key("Enter"), undefined],
  ["Enter in an empty task in a task", "- [ ] a\n  - [ ] |", key("Enter"), undefined],
  ["Enter in an empty bullet with children", "- a\n- |\n  - b", key("Enter"), undefined],
  ["Enter in an empty bullet in a quote", "> - a\n> - |", key("Enter"), undefined],
  ["Enter in the only bullet", "- |", key("Enter"), undefined],
  ["Enter with loose items", "- a\n\n- |", key("Enter"), undefined],
  ["Enter with two cursors", "- a|\n- b|", key("Enter"), undefined],
  ["Enter twice and undo twice", "- a|", key("Enter", "Enter", "Mod+z", "Mod+z"), "- a"],
  ["Home twice", "- one two|", key("Home", "Home"), "- one two"],
  ["Home in a wrapped item", `- ${"words of a long item ".repeat(12)}end|`, key("Home"), undefined],
  ["Shift Home and type", "- [ ] one|", async (p) => (await key("Shift+Home")(p), await p.keyboard.type("x")), "- [ ] x"],
  ["Home in code", "```\n- one|\n```", key("Home"), undefined],
  ["a link with two cursors", "a |\nb |", pick("[[Goa"), "a [[Goal]]\nb [[Goal]]"],
  ["a link between brackets", "a [[|]] b", pick("Goa"), "a [[Goal]] b"],
  ["a link and undo", "a |", async (p) => (await pick("[[Goa")(p), await key("Mod+z")(p)), undefined],
  ["a command behind text", "go 90 km/h then |", pick("/h1"), undefined],
  ["a command with words after it", "- one | two", pick("/h1"), undefined],
  ["a command in a task", "- [ ] one |", pick("/quote"), undefined],
  ["a command and undo", "a/b |", async (p) => (await pick("/h1")(p), await key("Mod+z")(p)), undefined],
  ["umlauts by composing keys", "- a|\n- b", async (p) => (await p.keyboard.insertText("ü"), await key("Delete")(p), await p.keyboard.insertText("ß")), undefined],
]
const browser = await launch()
const pages = await editors(browser)
const run = async (p, text, act) => {
  const { doc, at } = parse(T + text)
  const isTwo = at.length === 2 && !/two cursors/.test(act.label)
  await p.evaluate(([d, r]) => window.mount(d, r), [doc, isTwo ? [[at[0], at[1]]] : at.map((x) => [x, x])])
  await sleep(120)
  let problem = ""
  await act(p).catch((e) => (problem = e.message.split("\n")[0]))
  await sleep(30)
  const s = await state(p)
  const cut = { doc: s.doc.slice(T.length), sel: s.sel.map((r) => r.map((x) => x - T.length)) }
  return { ...cut, text: `${show(cut)} ${problem} ${s.errors.join()}` }
}
let bad = 0
for (const [label, text, act, wanted] of cases) {
  act.label = label
  const [o, n] = await Promise.all([run(pages.old, text, Object.assign((p) => act(p), { label })), run(pages.new, text, Object.assign((p) => act(p), { label }))])
  const ok = wanted === undefined ? "    " : n.doc === wanted ? "ok  " : "FAIL"
  if (ok === "FAIL") bad++
  console.log(`${ok} ${label}: ${JSON.stringify(text)}\n       new ${n.text}${o.text === n.text ? "  (as before)" : `\n       old ${o.text}`}`)
}

/* Text that is dropped somewhere else while the cursor is in an empty bullet. */
for (const [name, p] of Object.entries(pages)) {
  await p.evaluate(([d, r]) => window.mount(d, r), ["# T\n\nword\n\n- ", [[13, 13]]])
  await sleep(120)
  const at = await p.evaluate(() => window.at(9))
  await p.locator(".cm-content").evaluate((el, { x, y }) => {
    const data = new DataTransfer()
    data.setData("text/plain", "24. Dezember")
    el.dispatchEvent(new DragEvent("drop", { dataTransfer: data, clientX: x, clientY: y, bubbles: true, cancelable: true }))
  }, at)
  console.log(`     drop at the end of "word", ${name}: ${show(await state(p))}`)
}

/* Pictures that take a while. */
const uploads = [
  ["type before it", "one| two", async (p) => (await key("Home")(p), await p.keyboard.type("ABC "))],
  ["type at the place", "one| two", async (p) => p.keyboard.type(" and")],
  ["another program adds a line above", "one| two", (p) => p.evaluate(() => window.outside("# T\n\nnew line\none two"))],
  ["another program changes the line", "one| two", (p) => p.evaluate(() => window.outside("# T\n\nchanged two"))],
  ["another program changes the title", "one| two", (p) => p.evaluate(() => window.outside("---\na: 1\n---\n# U\n\none two"))],
  ["the line is deleted", "aa\none| two\nbb", (p) => key("Home", "Shift+End", "Backspace", "Backspace")(p)],
  ["all is replaced", "one| two", async (p) => (await key("Mod+a")(p), await p.keyboard.type("neu"))],
  ["a second picture", "one| two", async (p) => paste(p, "", "b.png")],
  ["undo meanwhile", "one| two", async (p) => (await p.keyboard.type("X"), await key("Mod+z")(p))],
]
for (const [label, text, act] of uploads) {
  for (const [name, p] of Object.entries(pages)) {
    const { doc, at } = parse(T + text)
    await p.unrouteAll()
    let n = 0
    await p.route("**/api/upload?*", async (r) => (await sleep(500 - 200 * n++), await r.fulfill({ json: { path: decodeURIComponent(new URL(r.request().url()).searchParams.get("name")) } })))
    await p.evaluate(([d, r]) => window.mount(d, r), [doc, [[at[0], at[0]]]])
    await sleep(60)
    await paste(p, "", "a.png")
    await act(p)
    await sleep(700)
    const s = await state(p)
    await p.evaluate(() => window.undo())
    console.log(`     picture, ${label}, ${name}: ${show(s)}  after undo ${show(await state(p))} ${s.errors.join()}`)
  }
}

if (process.env.BROWSER === "chromium") {
  for (const [name, p] of Object.entries(pages)) {
    const cdp = await p.context().newCDPSession(p)
    for (const [label, text, k] of [["at the end of an item", "- a|\n- b", "Delete"], ["in an empty bullet", "- a\n- |", "Enter"], ["behind Home", "- [ ] abc|", "Home"]]) {
      const { doc, at } = parse(T + text)
      await p.evaluate(([d, r]) => window.mount(d, r), [doc, [[at[0], at[0]]]])
      if (label === "behind Home") await key("Home")(p)
      for (const s of ["n", "に", "にほ"]) await cdp.send("Input.imeSetComposition", { text: s, selectionStart: s.length, selectionEnd: s.length })
      await cdp.send("Input.insertText", { text: "日本" })
      await sleep(80)
      const mid = show(await state(p))
      await key(k)(p)
      console.log(`     composing ${label}, ${name}: ${mid} then ${k} ${show(await state(p))}`)
    }
  }
}
await browser.close()
console.log(bad ? `${bad} FAILED` : "all as expected")
process.exitCode = bad ? 1 : 0
