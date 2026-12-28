import { findDelimiter } from "@gyrus/core"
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

const lineAt = (lines: HTMLElement[][], node: Node | null) => lines.findIndex((l) => l.some((el) => el.contains(node)))

/** Marks text with the keys: up and down take the next line, with Shift one line more, left and right move the start by a word, with Shift the end. False for any other key. */
export function markByKey(host: HTMLElement, { key, shiftKey }: { key: string; shiftKey: boolean }): boolean {
  const marked = window.getSelection()!
  const isOurs = !marked.isCollapsed && host.contains(marked.anchorNode)
  const step = { ArrowDown: 1, ArrowUp: -1 }[key]
  if (step) {
    const lines = linesOf(host)
    if (!lines.length) return false
    const panel = host.closest(".panel")!.getBoundingClientRect()
    let from = isOurs ? lineAt(lines, marked.anchorNode) : -1
    let to = isOurs ? lineAt(lines, marked.focusNode) : -1
    if (to < 0) from = to = Math.max(0, lines.findIndex(([el]) => el.getBoundingClientRect().top >= panel.top))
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
