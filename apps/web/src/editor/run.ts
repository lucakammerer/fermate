import { foldedRanges, unfoldEffect } from "@codemirror/language"
import { EditorView } from "@codemirror/view"
import { textStart } from "./head"

/** If a browser does not say that it has arrived. */
const RUN_MS = 900

const glow = (view: EditorView, at: number) =>
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (!view.dom.isConnected || at > view.state.doc.length) return
      const { node } = view.domAtPos(at)
      const line = (node instanceof Element ? node : node.parentElement)?.closest(".cm-line")
      line?.animate([{ boxShadow: "0 0 0 0 var(--accent)" }, { boxShadow: "0 0 0 2.5px var(--accent)", offset: 0.25 }, { boxShadow: "0 0 0 2.5px transparent" }], { duration: 1100, easing: "ease-out" })
    }),
  )

/** Goes to a line, which begins with 0, puts the cursor there and lights it up. With `run` the page is seen on its way. */
export function runTo(view: EditorView, line: number, run = false): void {
  const { doc } = view.state
  const { from, to } = doc.line(Math.min(doc.lines, line + 1))
  const at = Math.max(from, textStart(doc))
  const open: ReturnType<typeof unfoldEffect.of>[] = []
  foldedRanges(view.state).between(at, at, (a, b) => void (a < at && open.push(unfoldEffect.of({ from: a, to: b }))))
  const selection = { anchor: Math.max(at, to) }
  const page = view.dom.closest(".view")
  if (!run || !page || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    view.dispatch({ selection, effects: [...open, EditorView.scrollIntoView(at, { y: "center" })] })
    return void glow(view, at)
  }
  view.dispatch({ selection, effects: open })
  const { top, height } = view.lineBlockAt(at)
  const box = page.getBoundingClientRect()
  const way = view.documentTop + top + height / 2 - box.top - box.height / 2
  const end = Math.max(0, Math.min(page.scrollHeight - page.clientHeight, page.scrollTop + way))
  if (Math.abs(end - page.scrollTop) < 2) return void glow(view, at)
  const arrive = () => {
    clearTimeout(timer)
    page.removeEventListener("scrollend", arrive)
    if (!view.dom.isConnected || at > view.state.doc.length) return
    // Lines that were never drawn can be higher than was thought.
    view.dispatch({ effects: EditorView.scrollIntoView(at) })
    glow(view, at)
  }
  const timer = setTimeout(arrive, RUN_MS)
  page.addEventListener("scrollend", arrive)
  page.scrollTo({ top: end, behavior: "smooth" })
}
