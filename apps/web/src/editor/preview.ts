import { findDelimiter, hasCloze, maskInline } from "@gyrus/core"
import { foldable, foldEffect, foldedRanges, syntaxTree, unfoldEffect } from "@codemirror/language"
import { type EditorState, type Range, StateEffect, StateField } from "@codemirror/state"
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view"
import katex from "katex"

export interface CardBadge {
  line: number
  text: string
  due: boolean
}

export const setBadges = StateEffect.define<CardBadge[]>()

export const badgeField = StateField.define<Map<number, CardBadge>>({
  create: () => new Map(),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setBadges)) return new Map(e.value.map((b) => [b.line, b]))
    return value
  },
})

class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
  ) {
    super()
  }
  eq(o: MathWidget) {
    return o.tex === this.tex && o.display === this.display
  }
  toDOM() {
    const el = document.createElement("span")
    el.className = this.display ? "cm-math cm-math-display" : "cm-math"
    katex.render(this.tex, el, { throwOnError: false, displayMode: this.display })
    return el
  }
  ignoreEvent() {
    return false
  }
}

class BulletWidget extends WidgetType {
  constructor(
    readonly folded: boolean,
    readonly card: boolean,
  ) {
    super()
  }
  eq(o: BulletWidget) {
    return o.folded === this.folded && o.card === this.card
  }
  toDOM() {
    const el = document.createElement("span")
    el.className = `cm-bullet${this.folded ? " cm-bullet-folded" : ""}${this.card ? " cm-bullet-card" : ""}`
    el.setAttribute("aria-hidden", "true")
    return el
  }
  ignoreEvent() {
    return false
  }
}

class ImageWidget extends WidgetType {
  constructor(readonly target: string) {
    super()
  }
  eq(o: ImageWidget) {
    return o.target === this.target
  }
  toDOM() {
    const img = document.createElement("img")
    img.className = "cm-image"
    img.alt = this.target
    img.src = `/api/embed?target=${encodeURIComponent(this.target)}`
    return img
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super()
  }
  eq(o: CheckboxWidget) {
    return o.checked === this.checked
  }
  toDOM(view: EditorView) {
    const box = document.createElement("span")
    box.className = `cm-task${this.checked ? " cm-task-done" : ""}`
    box.setAttribute("role", "checkbox")
    box.setAttribute("aria-checked", String(this.checked))
    box.onmousedown = (e) => {
      e.preventDefault()
      const pos = view.posAtDOM(box)
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: this.checked ? " " : "x" }, userEvent: "input" })
    }
    return box
  }
  ignoreEvent() {
    return true
  }
}

const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif)$/i

class IndentWidget extends WidgetType {
  constructor(readonly em: number) {
    super()
  }
  eq(o: IndentWidget) {
    return o.em === this.em
  }
  toDOM() {
    const el = document.createElement("span")
    el.className = "cm-indent"
    el.style.width = `${this.em}em`
    return el
  }
}

const indentEm = (ws: string) => [...ws].reduce((w, ch) => w + (ch === "\t" ? 1.6 : 0.8), 0)

class BadgeWidget extends WidgetType {
  constructor(readonly badge: CardBadge) {
    super()
  }
  eq(o: BadgeWidget) {
    return o.badge.text === this.badge.text && o.badge.due === this.badge.due
  }
  toDOM() {
    const el = document.createElement("span")
    el.className = `cm-badge${this.badge.due ? " cm-badge-due" : ""}`
    el.textContent = this.badge.text
    return el
  }
}

class LinkWidget extends WidgetType {
  constructor(
    readonly target: string,
    readonly label: string,
    readonly embed: boolean,
  ) {
    super()
  }
  eq(o: LinkWidget) {
    return o.target === this.target && o.label === this.label && o.embed === this.embed
  }
  toDOM() {
    const el = document.createElement("a")
    el.className = `cm-wikilink${this.embed ? " cm-embed" : ""}`
    el.dataset.target = this.target
    el.textContent = this.embed ? `↳ ${this.label}` : this.label
    return el
  }
  ignoreEvent() {
    return false
  }
}

const hide = Decoration.replace({})
const delimMark = Decoration.mark({ class: "cm-delim" })
const clozeMark = Decoration.mark({ class: "cm-cloze" })
const tagMark = Decoration.mark({ class: "cm-tag" })
const idMark = Decoration.mark({ class: "cm-blockid" })
const cardLine = Decoration.line({ class: "cm-card-line" })
const fmLine = Decoration.line({ class: "cm-frontmatter" })
const codeLine = Decoration.line({ class: "cm-codeblock" })

const ITEM = /^(\s*)([-*+])(\s+)/
const ORDERED = /^(\s*)(\d+[.)])(\s+)/

function activeLines(state: EditorState): Set<number> {
  const s = new Set<number>()
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number
    const b = state.doc.lineAt(r.to).number
    for (let i = a; i <= b; i++) s.add(i)
  }
  return s
}

function frontmatterEnd(state: EditorState): number {
  if (state.doc.lines < 2 || state.doc.line(1).text !== "---") return 0
  for (let i = 2; i <= Math.min(state.doc.lines, 200); i++) if (/^(---|\.\.\.)$/.test(state.doc.line(i).text)) return i
  return 0
}

function build(view: EditorView): DecorationSet {
  const { state } = view
  const out: Range<Decoration>[] = []
  const active = view.hasFocus ? activeLines(state) : new Set<number>()
  const fmEnd = frontmatterEnd(state)
  const tree = syntaxTree(state)
  const badges = state.field(badgeField)
  const folded = foldedRanges(state)

  for (const { from, to } of view.visibleRanges) {
    let pos = from
    while (pos <= to) {
      const line = state.doc.lineAt(pos)
      pos = line.to + 1
      const n = line.number
      const text = line.text
      if (n <= fmEnd) {
        out.push(fmLine.range(line.from))
        continue
      }
      const node = tree.resolveInner(line.from, 1)
      let inCode = false
      for (let p: typeof node | null = node; p; p = p.parent) if (p.name === "FencedCode" || p.name === "CodeBlock") inCode = true
      if (inCode) {
        out.push(codeLine.range(line.from))
        continue
      }
      const isActive = active.has(n)
      const taken: [number, number][] = []
      const free = (a: number, b: number) => !taken.some(([x, y]) => a < y && b > x)
      const replace = (a: number, b: number, deco: Decoration) => {
        if (a >= b || !free(a, b)) return
        taken.push([a, b])
        out.push(deco.range(line.from + a, line.from + b))
      }

      const heading = /^(#{1,6})\s/.exec(text)
      if (heading) {
        out.push(Decoration.line({ class: `cm-h cm-h${heading[1].length}` }).range(line.from))
        if (!isActive) replace(0, heading[0].length, hide)
      }

      let body = 0
      const item = ITEM.exec(text)
      const ordered = !item && ORDERED.exec(text)
      if (item) {
        body = item[0].length
        const isFolded = (() => {
          let f = false
          folded.between(line.to, line.to + 1, (a) => {
            if (a === line.to) f = true
          })
          return f
        })()
        const isCard = !!findDelimiter(text.slice(body)) || hasCloze(text.slice(body))
        const em = indentEm(item[1])
        if (em) replace(0, item[1].length, Decoration.replace({ widget: new IndentWidget(em) }))
        replace(item[1].length, body, Decoration.replace({ widget: new BulletWidget(isFolded, isCard) }))
        out.push(Decoration.line({ attributes: { style: `padding-left: ${em + 1.2}em; text-indent: -${em + 1.2}em` } }).range(line.from))
        const task = /^\[( |x|X)\]\s/.exec(text.slice(body))
        if (task) {
          const done = task[1] !== " "
          replace(body, body + 3, Decoration.replace({ widget: new CheckboxWidget(done) }))
          if (done) out.push(Decoration.mark({ class: "cm-task-text" }).range(line.from + body + 4, line.to))
          body += task[0].length
        }
      } else if (ordered) {
        body = ordered[0].length
        out.push(Decoration.mark({ class: "cm-olmark" }).range(line.from + ordered[1].length, line.from + ordered[1].length + ordered[2].length))
      }

      const content = text.slice(body)
      const masked = maskInline(content)

      const idm = /\s\^([A-Za-z0-9-]+)\s*$/.exec(content)
      if (idm) {
        if (isActive) out.push(idMark.range(line.from + body + idm.index, line.to))
        else replace(body + idm.index, text.length, hide)
      }

      for (const m of content.matchAll(/(!?)\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g)) {
        const a = body + m.index!
        const b = a + m[0].length
        if (isActive) {
          taken.push([a, b])
          out.push(Decoration.mark({ class: "cm-wikilink-src" }).range(line.from + a, line.from + b))
        } else {
          const label = m[3] ?? m[2].replace(/#\^?/, " › ")
          const image = m[1] === "!" && IMAGE.test(m[2].split("#")[0])
          replace(a, b, Decoration.replace({ widget: image ? new ImageWidget(m[2].split("#")[0]) : new LinkWidget(m[2], label, m[1] === "!") }))
        }
      }

      for (const m of content.matchAll(/\$(?=\S)((?:\\\$|[^$\n])*?\S|\S)\$/g)) {
        if (content[m.index! - 1] === "$" || content[m.index! + m[0].length] === "$") continue
        const a = body + m.index!
        const b = a + m[0].length
        if (isActive) taken.push([a, b])
        else replace(a, b, Decoration.replace({ widget: new MathWidget(m[1], false) }))
      }
      const dm = /^\s*\$\$(.+)\$\$\s*$/.exec(content)
      if (dm && !isActive) replace(body, text.length, Decoration.replace({ widget: new MathWidget(dm[1], true) }))

      if (hasCloze(content)) {
        for (const m of masked.matchAll(/\{\{(?:c\d+::)?/g)) {
          const open = body + m.index!
          const close = text.indexOf("}}", open)
          if (close < 0) continue
          if (!isActive) {
            replace(open, open + m[0].length, hide)
            replace(close, close + 2, hide)
          }
          out.push(clozeMark.range(line.from + open, line.from + close + 2))
        }
      }

      const d = findDelimiter(content)
      if (d || hasCloze(content)) out.push(cardLine.range(line.from))
      if (d) out.push(delimMark.range(line.from + body + d.index, line.from + body + d.index + d.delim.length))

      for (const m of masked.matchAll(/(^|\s)(#[\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu)) {
        const a = body + m.index! + m[1].length
        if (free(a, a + m[2].length)) out.push(tagMark.range(line.from + a, line.from + a + m[2].length))
      }

      if (!isActive) {
        tree.iterate({
          from: line.from,
          to: line.to,
          enter: (nd) => {
            const a = nd.from - line.from
            const b = nd.to - line.from
            if (nd.name === "EmphasisMark" || nd.name === "StrikethroughMark" || (nd.name === "CodeMark" && nd.node.parent?.name === "InlineCode")) {
              replace(a, b, hide)
            } else if (nd.name === "Link" && free(a, b)) {
              const marks = nd.node.getChildren("LinkMark")
              const url = nd.node.getChild("URL")
              if (marks.length >= 2) {
                replace(a, marks[0].to - line.from, hide)
                replace(marks[1].from - line.from, b, hide)
                if (url) out.push(Decoration.mark({ class: "cm-mdlink", attributes: { "data-href": state.sliceDoc(url.from, url.to) } }).range(marks[0].to, marks[1].from))
              }
              return false
            }
          },
        })
      }

      const badge = badges.get(n - 1)
      if (badge && !isActive) out.push(Decoration.widget({ widget: new BadgeWidget(badge), side: 1 }).range(line.to))
    }
  }
  return Decoration.set(out, true)
}

export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = build(view)
    }
    update(u: ViewUpdate) {
      const badges = u.transactions.some((t) => t.effects.some((e) => e.is(setBadges) || e.is(foldEffect) || e.is(unfoldEffect)))
      if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || badges) this.decorations = build(u.view)
    }
  },
  {
    decorations: (v) => v.decorations,
    eventHandlers: {
      mousedown(e, view) {
        const el = e.target as HTMLElement
        if (el.classList.contains("cm-bullet")) {
          const pos = view.posAtDOM(el)
          const line = view.state.doc.lineAt(pos)
          let range: { from: number; to: number } | null = null
          foldedRanges(view.state).between(line.to, line.to + 1, (a, b) => {
            if (a === line.to) range = { from: a, to: b }
          })
          if (range) view.dispatch({ effects: unfoldEffect.of(range) })
          else {
            const r = foldable(view.state, line.from, line.to)
            if (r) view.dispatch({ effects: foldEffect.of(r) })
          }
          e.preventDefault()
          return true
        }
        return false
      },
    },
  },
)

export function badgeFor(state: number, due: string | undefined, locale: string, labels: { new: string; due: string }): { text: string; due: boolean } {
  if (state === 0 || !due) return { text: labels.new, due: false }
  const ms = new Date(due).getTime() - Date.now()
  if (ms <= 0) return { text: labels.due, due: true }
  const days = Math.max(1, Math.round(ms / 86_400_000))
  return { text: new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" }).format(days, "day"), due: false }
}
