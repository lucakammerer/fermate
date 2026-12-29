import { Annotation, type EditorState, Transaction, type TransactionSpec } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"

/** Marks text that the user did not type here. */
export const fromOutside = Annotation.define<boolean>()

interface Change {
  from: number
  to: number
  insert: string
}

/** Without the characters at both ends that stay. */
function trimmed(old: string, { from, to, insert }: Change): Change {
  const max = Math.min(to - from, insert.length)
  let start = 0
  while (start < max && old[from + start] === insert[start]) start++
  let end = 0
  while (end < max - start && old[to - 1 - end] === insert[insert.length - 1 - end]) end++
  return { from: from + start, to: to - end, insert: insert.slice(start, insert.length - end) }
}

/** One change for each group of lines that differs. */
function changesTo(old: string, text: string): Change[] {
  const [a, b] = [old.split("\n"), text.split("\n")]
  let first = 0
  while (first < a.length && first < b.length && a[first] === b[first]) first++
  let [endA, endB] = [a.length, b.length]
  while (endA > first && endB > first && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }

  // The number of lines that can stay from line i and line j on. In a huge change it would take too long, there no line stays.
  const width = endB - first + 1
  const isHuge = (endA - first) * width > 4_000_000
  const stay = new Uint32Array(isHuge ? 0 : (endA - first + 1) * width)
  const at = (i: number, j: number) => (i - first) * width + j - first
  if (!isHuge)
    for (let i = endA - 1; i >= first; i--)
      for (let j = endB - 1; j >= first; j--) stay[at(i, j)] = a[i] === b[j] ? stay[at(i + 1, j + 1)] + 1 : Math.max(stay[at(i + 1, j)], stay[at(i, j + 1)])

  const changes: Change[] = []
  let from = a.slice(0, first).reduce((n, line) => n + line.length + 1, 0)
  for (let i = first, j = first; i < endA || j < endB; ) {
    const start = j
    let to = from
    while (i < endA || j < endB) {
      if (!isHuge && i < endA && j < endB && a[i] === b[j]) break
      if (j === endB || (i < endA && (isHuge || stay[at(i + 1, j)] >= stay[at(i, j + 1)]))) to += a[i++].length + 1
      else j++
    }
    const lines = b.slice(start, j)
    // The last line has no line break after it, so there the one before it is part of the change.
    if (i < a.length) changes.push(trimmed(old, { from, to, insert: lines.map((line) => `${line}\n`).join("") }))
    else if (from) changes.push(trimmed(old, { from: from - 1, to: old.length, insert: lines.map((line) => `\n${line}`).join("") }))
    else changes.push(trimmed(old, { from, to: old.length, insert: lines.join("\n") }))
    from = to
    while (i < endA && j < endB && a[i] === b[j]) {
      from += a[i++].length + 1
      j++
    }
  }
  return changes
}

/** Replaces only what differs, so that the cursor stays in its line and undo leaves alone what others wrote. */
export function outsideEdit(state: EditorState, text: string, undoable: boolean): TransactionSpec {
  const changes = state.changes(changesTo(state.doc.toString(), text))
  const { head } = state.selection.main
  const atStart = state.doc.lineAt(head).from === head
  return {
    changes,
    // New lines in front of the line with the cursor push it down.
    selection: state.selection.map(changes, atStart ? 1 : -1),
    annotations: [fromOutside.of(true), Transaction.addToHistory.of(undoable)],
  }
}

/** Where a place in the text of an editor is in a newer text. */
export const placeIn = (state: EditorState, at: number, text: string): number => state.changes(changesTo(state.doc.toString(), text)).mapPos(at)

export function setText(view: EditorView, text: string, undoable: boolean): void {
  if (view.state.doc.toString() !== text) view.dispatch(outsideEdit(view.state, text, undoable))
}
