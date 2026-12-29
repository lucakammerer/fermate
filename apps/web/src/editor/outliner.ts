import { type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete"
import { foldEffect, foldService, foldable, foldedRanges, indentUnit, syntaxTree, unfoldEffect } from "@codemirror/language"
import { EditorSelection, type EditorState, type Extension, type Line, Prec, StateEffect, StateField } from "@codemirror/state"
import { type Command, Decoration, type DecorationSet, EditorView, WidgetType, keymap } from "@codemirror/view"
import type { MarkdownConfig } from "@lezer/markdown"
import { insert } from "./commands"
import { textStart } from "./head"

const indentOf = (text: string) => {
  let w = 0
  for (const ch of text) {
    if (ch === " ") w++
    else if (ch === "\t") w += 4 - (w % 4)
    else break
  }
  return w
}

const isItem = (text: string) => /^\s*([-*+]|\d+[.)])(\s|$)/.test(text)

const firstLine = (state: EditorState) => state.doc.lineAt(textStart(state.doc)).number

function subtreeEnd(state: EditorState, lineNo: number): number {
  const base = state.doc.line(lineNo)
  const ind = indentOf(base.text)
  let end = lineNo
  for (let n = lineNo + 1; n <= state.doc.lines; n++) {
    const l = state.doc.line(n)
    if (!l.text.trim()) {
      continue
    }
    if (indentOf(l.text) <= ind) break
    end = n
  }
  return end
}

export const frontmatter: MarkdownConfig = {
  defineNodes: ["Frontmatter"],
  parseBlock: [
    {
      name: "Frontmatter",
      before: "HorizontalRule",
      parse(cx, line) {
        if (cx.lineStart !== 0 || line.text !== "---") return false
        const start = cx.lineStart
        while (cx.nextLine()) {
          if (line.text === "---" || line.text === "...") {
            const end = cx.lineStart + line.text.length
            cx.nextLine()
            cx.addElement(cx.elt("Frontmatter", start, end))
            return true
          }
        }
        cx.addElement(cx.elt("Frontmatter", start, cx.lineStart))
        return true
      },
    },
  ],
}

const itemFold = foldService.of((state, from) => {
  const line = state.doc.lineAt(from)
  if (!isItem(line.text) && !/^#{1,6}\s/.test(line.text)) return null
  let end = sectionEnd(state, line.number)
  while (end > line.number && !state.doc.line(end).text.trim()) end--
  return end > line.number ? { from: line.to, to: state.doc.line(end).to } : null
})

function selectedItemLines(state: EditorState): { first: number; last: number } {
  const r = state.selection.main
  const first = state.doc.lineAt(r.from).number
  let last = state.doc.lineAt(r.to).number
  for (let n = first; n <= last; n++) if (isItem(state.doc.line(n).text)) last = Math.max(last, subtreeEnd(state, n))
  return { first, last }
}

const shiftItems =
  (dir: 1 | -1): Command =>
  (view) => {
    const { state } = view
    const first = state.doc.lineAt(state.selection.main.from)
    if (!isItem(first.text) && state.selection.main.empty) return false
    const unit = state.facet(indentUnit)
    const { first: a, last: b } = selectedItemLines(state)
    const changes = []
    for (let n = a; n <= b; n++) {
      const l = state.doc.line(n)
      if (!l.text.trim()) continue
      if (dir === 1) changes.push({ from: l.from, insert: unit })
      else {
        const m = /^(\t| {1,4})/.exec(l.text)
        if (!m) {
          if (n === a) return true
          continue
        }
        const cut = m[1] === "\t" ? 1 : Math.min(m[1].length, unit === "\t" ? 4 : unit.length)
        changes.push({ from: l.from, to: l.from + cut })
      }
    }
    view.dispatch(state.update({ changes, scrollIntoView: true, userEvent: "indent" }))
    return true
  }

const moveItem =
  (dir: 1 | -1): Command =>
  (view) => {
    const { state } = view
    const { first, last } = selectedItemLines(state)
    const block = state.doc.sliceString(state.doc.line(first).from, state.doc.line(last).to)
    const ind = indentOf(state.doc.line(first).text)
    if (dir === -1) {
      if (first === firstLine(state)) return true
      let target = first - 1
      while (target > firstLine(state) && indentOf(state.doc.line(target).text) > ind && state.doc.line(target).text.trim()) target--
      const from = state.doc.line(target).from
      const to = state.doc.line(last).to
      const above = state.doc.sliceString(from, state.doc.line(first).from - 1)
      const offset = state.selection.main.head - state.doc.line(first).from
      view.dispatch({
        changes: { from, to, insert: `${block}\n${above}` },
        selection: EditorSelection.cursor(from + offset),
        scrollIntoView: true,
        userEvent: "move.line",
      })
    } else {
      if (last === state.doc.lines) return true
      const next = last + 1
      const nextEnd = isItem(state.doc.line(next).text) ? subtreeEnd(state, next) : next
      const from = state.doc.line(first).from
      const below = state.doc.sliceString(state.doc.line(next).from, state.doc.line(nextEnd).to)
      const offset = state.selection.main.head - from
      view.dispatch({
        changes: { from, to: state.doc.line(nextEnd).to, insert: `${below}\n${block}` },
        selection: EditorSelection.cursor(from + below.length + 1 + offset),
        scrollIntoView: true,
        userEvent: "move.line",
      })
    }
    return true
  }

function sectionEnd(state: EditorState, n: number): number {
  const line = state.doc.line(n)
  const h = /^(#{1,6})\s/.exec(line.text)
  if (!h) return isItem(line.text) ? subtreeEnd(state, n) : n
  let end = n
  for (let i = n + 1; i <= state.doc.lines; i++) {
    const m = /^(#{1,6})\s/.exec(state.doc.line(i).text)
    if (m && m[1].length <= h[1].length) break
    end = i
  }
  return end
}

interface Zoom {
  from: number
  to: number
}

const setZoom = StateEffect.define<Zoom | null>()

class Crumb extends WidgetType {
  constructor(readonly trail: string) {
    super()
  }
  eq(o: Crumb) {
    return o.trail === this.trail
  }
  toDOM(view: EditorView) {
    const el = document.createElement("button")
    el.className = "cm-zoom-crumb"
    el.textContent = `← ${this.trail}`
    el.onmousedown = (e) => {
      e.preventDefault()
      view.dispatch({ effects: setZoom.of(null) })
    }
    return el
  }
}

function trailOf(state: EditorState, n: number): string {
  const parts: string[] = []
  let ind = indentOf(state.doc.line(n).text)
  for (let i = n - 1; i >= 1 && ind > 0; i--) {
    const t = state.doc.line(i).text
    if (t.trim() && isItem(t) && indentOf(t) < ind) {
      parts.unshift(t.replace(/^\s*([-*+]|\d+[.)])\s+/, "").replace(/\s\^[\w-]+$/, ""))
      ind = indentOf(t)
    }
  }
  if (parts.length) return parts.join(" › ")
  for (let i = 1; i <= Math.min(state.doc.lines, 40); i++) {
    const h = /^#\s+(.+)$/.exec(state.doc.line(i).text)
    if (h) return h[1]
  }
  return "…"
}

function zoomDecorations(state: EditorState, z: Zoom): DecorationSet {
  const doc = state.doc
  const first = doc.lineAt(z.from)
  const last = doc.lineAt(Math.min(z.to, doc.length))
  const out = []
  if (first.number > 1) out.push(Decoration.replace({ block: true, widget: new Crumb(trailOf(state, first.number)) }).range(0, doc.line(first.number - 1).to))
  if (last.number < doc.lines) out.push(Decoration.replace({ block: true }).range(doc.line(last.number + 1).from, doc.length))
  return Decoration.set(out)
}

const zoomField = StateField.define<{ zoom: Zoom | null; decos: DecorationSet }>({
  create: () => ({ zoom: null, decos: Decoration.none }),
  update(v, tr) {
    let zoom = v.zoom
    for (const e of tr.effects) if (e.is(setZoom)) zoom = e.value
    if (zoom && tr.docChanged && zoom === v.zoom) zoom = { from: tr.changes.mapPos(zoom.from, -1), to: tr.changes.mapPos(zoom.to, 1) }
    if (zoom === v.zoom && !tr.docChanged) return v
    return { zoom, decos: zoom ? zoomDecorations(tr.state, zoom) : Decoration.none }
  },
  provide: (f) => Prec.highest(EditorView.decorations.from(f, (v) => v.decos)),
})

function zoomAt(view: EditorView, n: number): boolean {
  const end = sectionEnd(view.state, n)
  const line = view.state.doc.line(n)
  view.dispatch({ effects: setZoom.of({ from: line.from, to: view.state.doc.line(end).to }), selection: EditorSelection.cursor(line.to), scrollIntoView: true })
  return true
}

const zoomIn: Command = (view) => {
  const line = view.state.doc.lineAt(view.state.selection.main.head)
  return isItem(line.text) || /^#{1,6}\s/.test(line.text) ? zoomAt(view, line.number) : false
}
const zoomOut: Command = (view) => {
  if (!view.state.field(zoomField).zoom) return false
  view.dispatch({ effects: setZoom.of(null), scrollIntoView: true })
  return true
}

function toggleFold(view: EditorView, n: number) {
  const line = view.state.doc.line(n)
  let range: { from: number; to: number } | null = null
  foldedRanges(view.state).between(line.to, line.to + 1, (a, b) => {
    if (a === line.to) range = { from: a, to: b }
  })
  if (range) view.dispatch({ effects: unfoldEffect.of(range) })
  else {
    const r = foldable(view.state, line.from, line.to)
    if (r) view.dispatch({ effects: foldEffect.of(r) })
  }
}

function moveBlock(view: EditorView, src: number, target: number) {
  const { state } = view
  const end = subtreeEnd(state, src)
  if (target >= src && target <= end + 1) return
  const lines: string[] = []
  for (let i = src; i <= end; i++) lines.push(state.doc.line(i).text)
  const from = /^\s*/.exec(lines[0])![0]
  const anchor = target <= state.doc.lines ? state.doc.line(target).text : ""
  const to = isItem(anchor) ? /^\s*/.exec(anchor)![0] : from
  const moved = lines.map((l) => (l.startsWith(from) ? to + l.slice(from.length) : l)).join("\n")
  const del = { from: state.doc.line(src).from, to: end < state.doc.lines ? state.doc.line(end + 1).from : state.doc.line(end).to }
  const ins = target <= state.doc.lines ? { from: state.doc.line(target).from, insert: `${moved}\n` } : { from: state.doc.length, insert: `\n${moved}` }
  view.dispatch({ changes: [del, ins], userEvent: "move.line" })
}

export function bulletDown(e: MouseEvent, view: EditorView, el: HTMLElement) {
  e.preventDefault()
  const src = view.state.doc.lineAt(view.posAtDOM(el)).number
  const x0 = e.clientX
  const y0 = e.clientY
  let marker: HTMLDivElement | null = null
  let target = 0
  const move = (m: MouseEvent) => {
    if (!marker && Math.hypot(m.clientX - x0, m.clientY - y0) < 5) return
    if (!marker) {
      marker = document.createElement("div")
      marker.className = "cm-drop-marker"
      document.body.append(marker)
      document.body.classList.add("cm-dragging")
    }
    const pos = view.posAtCoords({ x: m.clientX, y: m.clientY }, false)
    const line = view.state.doc.lineAt(pos)
    const box = view.coordsAtPos(line.from)
    const below = box && m.clientY > (box.top + box.bottom) / 2
    target = Math.max(below ? line.number + 1 : line.number, firstLine(view.state))
    const at = view.coordsAtPos(target <= view.state.doc.lines ? view.state.doc.line(target).from : view.state.doc.length)
    const rect = view.contentDOM.getBoundingClientRect()
    if (at) Object.assign(marker.style, { top: `${below && target > view.state.doc.lines ? at.bottom : at.top}px`, left: `${rect.left}px`, width: `${rect.width}px` })
  }
  const up = (u: MouseEvent) => {
    window.removeEventListener("mousemove", move)
    window.removeEventListener("mouseup", up)
    document.body.classList.remove("cm-dragging")
    if (marker) {
      marker.remove()
      moveBlock(view, src, target)
    } else if (u.altKey || u.metaKey || u.ctrlKey) zoomAt(view, src)
    else toggleFold(view, src)
  }
  window.addEventListener("mousemove", move)
  window.addEventListener("mouseup", up)
}

/** Where the words of a line start, behind its bullet and its box. In code a bullet is text. */
function wordsStart(state: EditorState, line: Line): number {
  const m = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/.exec(line.text)
  return m && syntaxTree(state).resolveInner(line.from + m[1].length, 1).name === "ListMark" ? line.from + m[0].length : line.from
}

const toWords =
  (extend: boolean): Command =>
  (view) => {
    const { main, ranges } = view.state.selection
    const start = wordsStart(view.state, view.state.doc.lineAt(main.head))
    if (ranges.length > 1 || main.head < start || view.moveToLineBoundary(main, false).head >= start) return false
    view.dispatch({ selection: EditorSelection.single(extend ? main.anchor : start, start), scrollIntoView: true, userEvent: "select" })
    return true
  }

/** At the end of a line the next one is joined to it without its bullet. */
const joinNext: Command = ({ state, dispatch }) => {
  const { main, ranges } = state.selection
  const line = state.doc.lineAt(main.head)
  if (ranges.length > 1 || !main.empty || main.head < line.to || !line.text.trim() || line.number === state.doc.lines) return false
  const next = state.doc.line(line.number + 1)
  const start = wordsStart(state, next)
  if (start === next.from) return false
  dispatch(state.update({ changes: { from: line.to, to: start }, scrollIntoView: true, userEvent: "delete.forward" }))
  return true
}

/** A list that is pasted into an empty item takes its place, word by word. One line can also be a date or a number below zero, so it is only text. */
const pasteList = EditorView.domEventHandlers({
  paste(e, view) {
    const { state } = view
    const { main, ranges } = state.selection
    const line = state.doc.lineAt(main.head)
    const text = e.clipboardData?.getData("text/plain") ?? ""
    const isEmptyItem = main.empty && ranges.length === 1 && main.head === line.to && main.head > line.from && wordsStart(state, line) === line.to
    if (!isEmptyItem || !isItem(text.split("\n")[0]) || text.split("\n").filter(isItem).length < 2) return false
    const [indent, own] = [line.text, text].map((t) => /^[ \t]*/.exec(t)![0])
    const list = text.slice(own.length).replace(new RegExp(`\\n${own}(?=[^\\r\\n])`, "g"), `\n${indent}`)
    const insert = state.toText(list)
    const from = line.from + indent.length
    view.dispatch({ changes: { from, to: line.to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true, userEvent: "input.paste" })
    return true
  },
})

export function outliner(): Extension {
  return [
    itemFold,
    zoomField,
    pasteList,
    keymap.of([
      { key: "Home", run: toWords(false), shift: toWords(true) },
      { mac: "Cmd-ArrowLeft", run: toWords(false), shift: toWords(true) },
      { key: "Delete", run: joinNext },
      { key: "Mod-.", run: zoomIn },
      { key: "Escape", run: zoomOut },
      { key: "Mod-Shift-.", run: zoomOut },
      { key: "Tab", run: shiftItems(1) },
      { key: "Shift-Tab", run: shiftItems(-1) },
      { key: "Alt-ArrowUp", run: moveItem(-1) },
      { key: "Alt-ArrowDown", run: moveItem(1) },
    ]),
  ]
}

export function detectIndent(text: string): string {
  return /\n\t+[-*+\d]/.test(text) ? "\t" : "  "
}

export interface LinkName {
  label: string
  detail: string
  /** What is written in the link. */
  target: string
}

export function linkCompletion(getNames: () => LinkName[]) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const m = ctx.matchBefore(/\[\[[^\]\n]*$/)
    if (!m) return null
    const options: Completion[] = getNames().map((n) => ({
      label: n.label,
      detail: n.detail,
      type: "text",
      apply: (view, _c, from, to) => insert(view, from, view.state.sliceDoc(to, to + 2) === "]]" ? to + 2 : to, `${n.target}]]`),
    }))
    return { from: m.from + 2, options, validFor: /^[^\]\n]*$/ }
  }
}
