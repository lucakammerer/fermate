import { isCodeItem, withoutId } from "@fermate/core"
import { type ChangeSpec, EditorSelection, EditorState, type Extension, type SelectionRange, type StateCommand, type Transaction, type TransactionSpec } from "@codemirror/state"
import { keymap } from "@codemirror/view"
import { readNote } from "./blocks"
import { fromOutside } from "./sync"

const lines = new WeakMap<object, Set<number>>()

/** The numbers of the lines that end in the id of a block and not in an exponent. */
export function idLines(state: EditorState): Set<number> {
  let found = lines.get(state.doc)
  if (!found) {
    const { source, blocks } = readNote(state.doc)
    const withId = blocks.filter((b) => withoutId(source, b).length < b.end - b.start)
    found = new Set(withId.map((b) => b.line + (isCodeItem(b) ? 1 : b.lineCount)))
    lines.set(state.doc, found)
  }
  return found
}

interface Id {
  /** With the space in front of it. */
  text: string
  from: number
  to: number
  line: { from: number; to: number }
  /** Where the text of the line starts, behind the bullet. */
  start: number
}

function idAt(state: EditorState, pos: number): Id | null {
  const line = state.doc.lineAt(pos)
  const m = /\s\^[A-Za-z0-9-]+\s*$/.exec(line.text)
  if (!m || !idLines(state).has(line.number)) return null
  const bullet = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?/.exec(line.text)![0].length
  const from = line.from + m.index
  return { text: m[0].trimEnd(), from, to: line.to, line, start: Math.min(line.from + bullet, from) }
}

/** The id is not shown, so the cursor stays in front of it. A selection of the whole text takes it along. */
function inFront(state: EditorState, r: SelectionRange): SelectionRange {
  const id = idAt(state, r.head)
  if (!id || r.to <= id.from || r.from < id.line.from || (!r.empty && r.from <= id.start)) return r
  const [anchor, head] = [Math.min(r.anchor, id.from), Math.min(r.head, id.from)]
  return EditorSelection.range(anchor, head)
}

function select(tr: Transaction): TransactionSpec | readonly TransactionSpec[] {
  const { ranges, mainIndex } = tr.newSelection
  const next = ranges.map((r) => inFront(tr.startState, r))
  if (next.every((r, i) => r === ranges[i])) return tr
  return [tr, { selection: EditorSelection.create(next, mainIndex), sequential: true }]
}

/** Puts the id back to the end of its line, where text or a line break came between them. */
function edit(tr: Transaction): TransactionSpec | readonly TransactionSpec[] {
  const { startState, newDoc: doc } = tr
  const fixes: ChangeSpec[] = []
  let instead: TransactionSpec | undefined
  tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    const id = idAt(startState, fromA)
    const isDeletion = !inserted.length && tr.isUserEvent("delete") && startState.selection.main.empty
    if (id && isDeletion && toA > id.from && toA <= id.to && fromA > id.start) {
      instead = fromA < id.from ? { changes: { from: fromA, to: id.from }, selection: { anchor: fromA }, userEvent: "delete" } : {}
      return
    }
    const first = doc.lineAt(fromB)
    const last = doc.lineAt(toB)
    if (id && inserted.lines > 1 && fromA > id.start && toA <= id.from) {
      const at = toB + id.from - toA
      fixes.push({ from: first.to, insert: id.text }, { from: at, to: at + id.text.length })
      return
    }
    const below = toA > fromA && startState.doc.lineAt(toA).from > fromA ? idAt(startState, toA) : null
    const at = id && toA >= id.to && fromA >= id.to ? tr.changes.mapPos(id.from) : -1
    if (id && at >= 0 && at + id.text.length < last.to && first.number === last.number) {
      const own = below ? below.text.length : 0
      if (own) fixes.push({ from: at, to: at + id.text.length }, { from: last.to - own, to: last.to, insert: id.text })
      else fixes.push({ from: at, to: at + id.text.length }, { from: last.to, insert: id.text })
    } else if (!id && below && below.from <= below.start && toA <= below.from) fixes.push({ from: last.to - below.text.length, to: last.to })
  })
  if (instead) return instead
  return fixes.length ? [tr, { changes: fixes, sequential: true }] : tr
}

const hiding = EditorState.transactionFilter.of((tr) => {
  if (tr.annotation(fromOutside)) return tr
  return tr.docChanged ? edit(tr) : tr.selection ? select(tr) : tr
})

/** From the end of the text the next step to the right is the next line. */
const right =
  (extend: boolean): StateCommand =>
  ({ state, dispatch }) => {
    const { anchor, head, empty } = state.selection.main
    const id = idAt(state, head)
    if (head !== id?.from || id.to === state.doc.length || (!empty && !extend)) return false
    dispatch(state.update({ selection: EditorSelection.single(extend ? anchor : id.to + 1, id.to + 1), scrollIntoView: true, userEvent: "select" }))
    return true
  }

const arrows = ["ArrowRight", "Alt-ArrowRight", "Ctrl-ArrowRight"].map((key) => ({ key, run: right(false), shift: right(true) }))

/** Ids stand in the file and are not shown. Whatever is typed, split or joined, a card keeps its id, and with it what was learned. */
export const keepIds: Extension = [hiding, keymap.of(arrows)]
