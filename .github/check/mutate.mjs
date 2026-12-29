import { readFileSync, writeFileSync } from "node:fs"

/** Takes one of the repairs back, to see which test tells. */
const [, , name] = process.argv
const swap = (file, pairs) => {
  let text = readFileSync(file, "utf8")
  for (const [from, to] of pairs) {
    if (!text.includes(from)) throw new Error(`${file} has no ${from}`)
    text = text.replace(from, to)
  }
  writeFileSync(file, text)
}
const NOTE = "apps/web/src/pages/Note.tsx"
const PDF = "apps/web/src/pages/Pdf.tsx"
const ways = {
  none: () => {},
  lost: () => swap("apps/web/src/lib/events.ts", [["let lost = true", 'let lost = !!globalThis.document?.getElementById("start")']]),
  flush: () => {
    swap(NOTE, [['import { flushSync } from "react-dom"\n', ""], ["else flushSync(() => setFailed(", "else ((f: () => void) => f())(() => setFailed("]])
    swap(PDF, [['import { flushSync } from "react-dom"\n', ""], ["flushSync(() => setFailed(true))", "setFailed(true)"]])
  },
  came: () => {
    swap(NOTE, [["if (came.current > before) load()", "if (came.current > before + 1e9) load()"]])
    swap(PDF, [["came.current > before ? show()", "came.current > before + 1e9 ? show()"]])
  },
  tools: () => swap(PDF, [["if (!tools.current?.contains(document.activeElement)) setMarked(null)", "setMarked(null)"]]),
  backspace: () => swap("apps/web/src/editor/setup.ts", [["run: whenRead(deleteMarkupBackward)", "run: deleteMarkupBackward"]]),
}
ways[name]()
