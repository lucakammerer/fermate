import { parseFrontmatter } from "@fermate/core"
import { EditorState, type Extension, Prec, StateEffect, StateField, type Text } from "@codemirror/state"
import { Decoration, type DecorationSet, EditorView, WidgetType, keymap } from "@codemirror/view"
import { fromOutside } from "./sync"

/** The number of the last line of the properties, or 0. */
export function propertiesEnd(doc: Text): number {
  if (doc.lines < 2 || doc.line(1).text !== "---") return 0
  for (let i = 2; i <= Math.min(doc.lines, 200); i++) if (/^(---|\.\.\.)$/.test(doc.line(i).text)) return i
  return 0
}

const starts = new WeakMap<Text, number>()

/** Where the text starts: behind the properties and the heading that the page shows as its title. */
export function textStart(doc: Text): number {
  let start = starts.get(doc)
  if (start !== undefined) return start
  const isBlank = (n: number) => n <= doc.lines && !doc.line(n).text.trim()
  const end = propertiesEnd(doc)
  let n = end + 1
  while (isBlank(n) && n < doc.lines) n++
  const heading = n <= doc.lines ? /^#(?:\s+(.*?))?\s*$/.exec(doc.line(n).text) : null
  const named = heading && end ? parseFrontmatter(doc.sliceString(0, doc.line(end).to)).title : undefined
  // A title in the properties goes before the heading, which then says something else.
  if (heading && (typeof named !== "string" || !named.trim() || named === heading[1])) {
    n++
    if (isBlank(n) && n < doc.lines) n++
  } else n = end + 1
  start = n > doc.lines ? doc.length : doc.line(n).from
  starts.set(doc, start)
  return start
}

/** Where the first words are, behind a bullet. */
export const firstWords = (doc: Text): number => {
  const { from, text } = doc.lineAt(textStart(doc))
  return from + (/^\s*(?:[-*+]|\d+[.)])\s/.exec(text)?.[0].length ?? 0)
}

/** A note that is nothing but its title has no line to write in. */
export const withLine = (text: string): string => {
  const doc = EditorState.create({ doc: text }).doc
  const start = textStart(doc)
  return start && start === doc.length && doc.line(doc.lines).text ? `${text}\n` : text
}

const setRaw = StateEffect.define<boolean>()

class Placeholder extends WidgetType {
  constructor(readonly text: string) {
    super()
  }
  eq(o: Placeholder) {
    return o.text === this.text
  }
  toDOM() {
    const el = Object.assign(document.createElement("span"), { className: "cm-placeholder", textContent: this.text })
    el.setAttribute("aria-hidden", "true")
    return el
  }
  ignoreEvent() {
    return false
  }
}

const drawn = (doc: Text, placeholder: string): DecorationSet => {
  const start = textStart(doc)
  const isEmpty = !doc.sliceString(start).trim()
  return Decoration.set([...(start ? [Decoration.replace({ block: true }).range(0, start - 1)] : []), ...(isEmpty ? [Decoration.widget({ widget: new Placeholder(placeholder), side: 1 }).range(start)] : [])])
}

/** Shows what stands above the text as it is written, until the cursor leaves it. */
export function showHead(view: EditorView): void {
  view.dispatch({ effects: [setRaw.of(true), EditorView.scrollIntoView(0)], selection: { anchor: 0 } })
  view.focus()
}

/** Hides the properties and the heading above the text and keeps them from being changed here. `up` is called when the cursor wants to go there. */
export function head(placeholder: string, up: () => void): Extension {
  const raw = StateField.define<boolean>({
    create: () => false,
    update(v, tr) {
      for (const e of tr.effects) if (e.is(setRaw)) return e.value
      return v && tr.state.selection.main.head < textStart(tr.state.doc)
    },
  })
  const shown = StateField.define<DecorationSet>({
    create: (state) => drawn(state.doc, placeholder),
    update(v, tr) {
      const isRaw = tr.state.field(raw)
      if (isRaw) return Decoration.none
      return tr.docChanged || tr.startState.field(raw) ? drawn(tr.state.doc, placeholder) : v
    },
    provide: (f) => EditorView.decorations.from(f),
  })
  const leave = (view: EditorView, isLeaving: (at: number, start: number) => boolean) => {
    const { main } = view.state.selection
    if (view.state.field(raw) || !main.empty || !isLeaving(main.head, textStart(view.state.doc))) return false
    up()
    return true
  }
  return [
    raw,
    shown,
    EditorState.changeFilter.of((tr) => {
      const start = textStart(tr.startState.doc)
      return !start || tr.startState.field(raw) || !!tr.annotation(fromOutside) || !tr.changes.touchesRange(0, start - 1)
    }),
    EditorState.transactionFilter.of((tr) => {
      if (tr.startState.field(raw) || tr.effects.some((e) => e.is(setRaw))) return tr
      const start = textStart(tr.newDoc)
      const { ranges } = tr.newSelection
      if (ranges.every((r) => r.from >= start)) return tr
      const { anchor, head: at } = tr.newSelection.main
      return [tr, { selection: { anchor: Math.max(anchor, start), head: Math.max(at, start) }, sequential: true }]
    }),
    Prec.high(
      keymap.of([
        {
          key: "ArrowUp",
          run: (view) =>
            leave(view, (at, start) => {
              const next = view.moveVertically(view.state.selection.main, false).head
              return next < start || next === at || (next === start && view.state.doc.lineAt(at).from === start && view.coordsAtPos(at)?.top === view.coordsAtPos(start)?.top)
            }),
        },
        { key: "ArrowLeft", run: (view) => leave(view, (at) => at <= firstWords(view.state.doc)) },
        { key: "Backspace", run: (view) => leave(view, (at, start) => at === start) },
      ]),
    ),
  ]
}
