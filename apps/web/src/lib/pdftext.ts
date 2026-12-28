import { findDelimiter } from "@fermate/core"
import type { Highlight as Kept } from "./highlights"

/** The words of a page are in many small elements. These are the lines that a reader sees. */
function linesOf(host: HTMLElement): HTMLElement[][] {
  const lines: HTMLElement[][] = []
  for (const layer of host.querySelectorAll(".textLayer")) {
    let last: DOMRect | undefined
    for (const el of layer.querySelectorAll<HTMLElement>("span:not(.markedContent)")) {
      if (!el.textContent!.trim()) continue
      const r = el.getBoundingClientRect()
      if (last && Math.abs(r.top - last.top) < last.height / 2 && r.left >= last.left) lines.at(-1)!.push(el)
      else lines.push([el])
      last = r
    }
  }
  return lines
}

interface Caret {
  node: Node
  offset: number
}

/** The place in the text that is closest to a point, in its line as long as there is one. Between two columns it is in that of `from`. */
function caretAt(host: HTMLElement, x: number, y: number, from = x): Caret | undefined {
  const words = [...host.querySelectorAll<HTMLElement>(".textLayer span:not(.markedContent)")].filter((el) => el.textContent!.trim()).map((el) => ({ el, r: el.getBoundingClientRect() }))
  if (!words.length) return
  // On a word the browser knows best, also in text that runs sideways.
  const over = words.find(({ r }) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)?.el.firstChild
  const place = over && document.caretPositionFromPoint?.(x, y)
  if (place && place.offsetNode === over) return { node: over, offset: place.offset }
  const off = (r: DOMRect) => Math.abs(y - (r.top + r.bottom) / 2)
  const outside = (r: DOMRect) => Math.max(0, off(r) - r.height / 2)
  // The lines of two columns are not always level, so of those at this height the closest one counts.
  const beside = (r: DOMRect) => Math.max(0, r.left - x, x - r.right)
  const near = words.reduce((a, b) => (outside(b.r) - outside(a.r) || beside(b.r) - beside(a.r) || off(b.r) - off(a.r)) < 0 ? b : a).r
  const line = words.filter(({ r }) => Math.abs(r.top + r.bottom - near.top - near.bottom) < near.height)
  const before = line.filter(({ r }) => r.left <= x).sort((a, b) => b.r.right - a.r.right)[0]
  const after = line.filter(({ r }) => r.right >= x).sort((a, b) => a.r.left - b.r.left)[0]
  const { el, r } = (from <= x ? (before ?? after) : (after ?? before))!
  const node = el.firstChild!
  const all = node.textContent!.length
  if (x <= r.left || x >= r.right) return { node, offset: x <= r.left ? 0 : all }
  const hit = document.caretPositionFromPoint?.(x, (r.top + r.bottom) / 2)
  return { node, offset: hit?.offsetNode === node ? hit.offset : Math.round(((x - r.left) / r.width) * all) }
}

/** Marks text with the mouse. The browser takes the end of the page, or of another line, for a pointer that is not on a word. */
export function markByMouse(host: HTMLElement): () => void {
  let start: { x: number; y: number; caret: Caret } | undefined
  let at: { x: number; y: number } | undefined
  const mark = () => {
    if (!start || !at) return
    const s = window.getSelection()!
    const { caret, x } = start
    const end = caretAt(host, at.x, at.y, x)
    if (!end || (s.anchorNode === caret.node && s.anchorOffset === caret.offset && s.focusNode === end.node && s.focusOffset === end.offset)) return
    s.setBaseAndExtent(caret.node, caret.offset, end.node, end.offset)
  }
  const onDown = (e: MouseEvent) => {
    at = undefined
    if (e.button === 0 && e.detail === 1 && !e.shiftKey) window.getSelection()!.removeAllRanges()
    const caret = e.button === 0 && e.detail === 1 && !e.shiftKey ? caretAt(host, e.clientX, e.clientY) : undefined
    start = caret && { x: e.clientX, y: e.clientY, caret }
  }
  const onMove = (e: MouseEvent) => {
    if (!start || !(e.buttons & 1)) return void (start = undefined)
    if (!at && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 3) return
    at = { x: e.clientX, y: e.clientY }
    mark()
  }
  const onUp = () => (mark(), (start = undefined))
  // On Linux and Windows the browser wants to move the text that is marked under the pointer, and then no further move arrives.
  const onDrag = (e: DragEvent) => start && e.preventDefault()
  host.addEventListener("mousedown", onDown)
  host.addEventListener("dragstart", onDrag)
  window.addEventListener("mousemove", onMove)
  // Before anything reads what is marked.
  window.addEventListener("mouseup", onUp, true)
  // The browser marks by itself after each move, and while the page is scrolled at its edge.
  document.addEventListener("selectionchange", mark)
  return () => {
    host.removeEventListener("mousedown", onDown)
    host.removeEventListener("dragstart", onDrag)
    window.removeEventListener("mousemove", onMove)
    window.removeEventListener("mouseup", onUp, true)
    document.removeEventListener("selectionchange", mark)
  }
}

const lineAt = (lines: HTMLElement[][], node: Node | null) => lines.findIndex((l) => l.some((el) => el.contains(node)))

/** Marks text with the keys: up and down take the next line, with Shift one line more, left and right move the start by a word, with Shift the end. False for any other key. */
export function markByKey(host: HTMLElement, { key, shiftKey }: { key: string; shiftKey: boolean }): boolean {
  const marked = window.getSelection()!
  const isOurs = !marked.isCollapsed && host.contains(marked.anchorNode)
  const step = { ArrowDown: 1, ArrowUp: -1 }[key]
  if (step) {
    const lines = linesOf(host)
    if (!lines.length) return false
    const view = host.closest(".view")!.getBoundingClientRect()
    let from = isOurs ? lineAt(lines, marked.anchorNode) : -1
    let to = isOurs ? lineAt(lines, marked.focusNode) : -1
    if (to < 0) from = to = Math.max(0, lines.findIndex(([el]) => el.getBoundingClientRect().top >= view.top))
    else {
      to = Math.min(lines.length - 1, Math.max(0, to + step))
      if (!shiftKey) from = to
    }
    const isUp = to < from
    const [first, last] = [lines[from][isUp ? lines[from].length - 1 : 0].firstChild!, lines[to][isUp ? 0 : lines[to].length - 1].firstChild!]
    marked.setBaseAndExtent(first, isUp ? first.textContent!.length : 0, last, isUp ? 0 : last.textContent!.length)
    lines[to][0].scrollIntoView({ block: "center" })
    return true
  }
  const way = { ArrowRight: "forward", ArrowLeft: "backward" }[key]
  if (!way || !isOurs) return false
  const { anchorNode, anchorOffset, focusNode, focusOffset } = marked
  if (shiftKey) marked.modify("extend", way, "word")
  else {
    marked.collapse(anchorNode, anchorOffset)
    marked.modify("move", way, "word")
    marked.setBaseAndExtent(marked.anchorNode!, marked.anchorOffset, focusNode!, focusOffset)
  }
  if (marked.isCollapsed || !host.contains(marked.anchorNode) || !host.contains(marked.focusNode)) marked.setBaseAndExtent(anchorNode!, anchorOffset, focusNode!, focusOffset)
  return true
}

/** What was marked in the PDF, without the question that was written to it and the signs for Markdown. */
function words(text: string): string {
  const d = findDelimiter(text)
  return (d ? text.slice(d.index + d.delim.length) : text).replace(/\\(?=[^\w\s])/g, "").replace(/\s/g, "")
}

/** Where these texts stand on a page that is drawn. Spaces do not count, as a line can end anywhere in them. */
export function placesOf(page: HTMLElement, kept: Kept[]): Range[] {
  const letters: [node: Text, at: number][] = []
  let all = ""
  const nodes = document.createTreeWalker(page, NodeFilter.SHOW_TEXT)
  while (nodes.nextNode()) {
    const node = nodes.currentNode as Text
    for (let i = 0; i < node.data.length; i++) {
      if (/\s/.test(node.data[i])) continue
      letters.push([node, i])
      all += node.data[i]
    }
  }
  return kept.flatMap(({ text }) => {
    const wanted = words(text)
    const at = wanted ? all.indexOf(wanted) : -1
    if (at < 0) return []
    const range = document.createRange()
    range.setStart(...letters[at])
    const [node, end] = letters[at + wanted.length - 1]
    range.setEnd(node, end + 1)
    return [range]
  })
}

/** All places that are coloured, in all PDFs that are open. Browsers without it only show them in the list. */
export const marks = typeof Highlight === "undefined" ? undefined : new Highlight()
if (marks) CSS.highlights.set("kept", marks)
