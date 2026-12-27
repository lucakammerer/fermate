import { findDelimiter, hasCloze, isCodeItem, maskInline, withoutId } from "@gyrus/core"
import { foldEffect, foldedRanges, syntaxTree, unfoldEffect } from "@codemirror/language"
import { type EditorState, Facet, type Range, StateEffect, StateField } from "@codemirror/state"
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view"
import { api } from "../lib/api"
import { base } from "../lib/base"
import { renderMarkdown } from "../lib/render"
import { MathWidget, readNote } from "./blocks"
import { bulletDown } from "./outliner"

export const notePath = Facet.define<string, string>({ combine: (v) => v[0] ?? "" })
/** Where a link opens: in its tab, beside the note or in a tab of its own. */
export type Place = "here" | "side" | "tab"
export type LinkHandler = (target: string, place: Place, isMarkdown?: boolean) => void
export const linkHandler = Facet.define<LinkHandler, LinkHandler>({ combine: (v) => v[0] ?? (() => {}) })

class EmbedWidget extends WidgetType {
  constructor(readonly target: string) {
    super()
  }
  eq(o: EmbedWidget) {
    return o.target === this.target
  }
  toDOM(view: EditorView) {
    const box = document.createElement("div")
    box.className = "cm-embed-block"
    const head = document.createElement("a")
    head.className = "cm-wikilink cm-embed-title"
    head.dataset.target = this.target
    head.textContent = this.target.replace(/#\^?/, " › ")
    const body = document.createElement("div")
    body.className = "cm-embed-body card-body"
    box.append(head, body)
    api.preview(this.target, view.state.facet(notePath)).then(
      (p) => {
        body.innerHTML = renderMarkdown(p.markdown)
        view.requestMeasure()
      },
      () => (body.textContent = "…"),
    )
    return box
  }
  ignoreEvent() {
    return false
  }
}

interface CardBadge {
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
    img.src = `${base}/api/embed?target=${encodeURIComponent(this.target)}`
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
const idMark = Decoration.mark({ class: "cm-blockid" })
const fmLine = Decoration.line({ class: "cm-frontmatter" })
const codeLine = Decoration.line({ class: "cm-codeblock" })
const fenceLine = Decoration.line({ class: "cm-codeblock cm-fence" })

const ITEM = /^(\s*)([-*+])(\s+)/
const ORDERED = /^(\s*)(\d+[.)])(\s+)/

function activeLines(state: EditorState, focused: boolean): Set<number> {
  const s = new Set<number>()
  if (!focused) return s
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

/** The numbers of the lines that end in the id of a block and not in an exponent. */
export function idLines(state: EditorState): Set<number> {
  const { source, blocks } = readNote(state.doc)
  const withId = blocks.filter((b) => withoutId(source, b).length < b.end - b.start)
  return new Set(withId.map((b) => b.line + (isCodeItem(b) ? 1 : b.lineCount)))
}

function build(view: EditorView, ids: Set<number>): DecorationSet {
  const { state } = view
  const out: Range<Decoration>[] = []
  const active = activeLines(state, view.hasFocus)
  const fmEnd = frontmatterEnd(state)
  const tree = syntaxTree(state)
  const badges = state.field(badgeField)
  const folded = foldedRanges(state)
  const math = readNote(state.doc).math.filter((f) => f.end > view.viewport.from && f.start < view.viewport.to)

  let pos = 0
  for (const { from, to } of view.visibleRanges) {
    // A line with a formula in it can be in two ranges.
    pos = Math.max(pos, from)
    while (pos <= to) {
      const line = state.doc.lineAt(pos)
      pos = line.to + 1
      const n = line.number
      const text = line.text
      if (n <= fmEnd) {
        out.push(fmLine.range(line.from))
        continue
      }
      // Only what is before, between and after formulas is text.
      const inside = math.find((f) => f.start < line.from && f.end > line.from)
      if (inside && inside.end >= line.to) continue
      const node = tree.resolveInner(line.from, 1)
      let inCode = false
      for (let p: typeof node | null = node; p; p = p.parent) if (p.name === "FencedCode" || p.name === "CodeBlock") inCode = true
      if (inCode) {
        out.push((/^\s*(```|~~~)/.test(text) ? fenceLine : codeLine).range(line.from))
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
      const starting = math.filter((f) => f.start >= line.from && f.start < line.to)
      for (const f of starting) taken.push([f.start - line.from, f.end - line.from])
      const open = starting.find((f) => f.end > line.to)

      const heading = !inside && /^(#{1,6})\s/.exec(text)
      if (heading) {
        out.push(Decoration.line({ class: `cm-h cm-h${heading[1].length}` }).range(line.from))
        if (!isActive) replace(0, heading[0].length, hide)
      }

      let body = inside ? inside.end - line.from : 0
      if (body) taken.push([0, body])
      const item = !inside && ITEM.exec(text)
      const ordered = !inside && !item && ORDERED.exec(text)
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

      const content = open ? text.slice(body, open.start - line.from) : text.slice(body)
      const masked = maskInline(content)

      const idm = ids.has(n) && /\s\^([A-Za-z0-9-]+)\s*$/.exec(content)
      if (idm) {
        if (isActive) out.push(idMark.range(line.from + body + idm.index, line.to))
        else replace(body + idm.index, text.length, hide)
      }

      for (const m of content.matchAll(/(!?)\[\[([^\]|\n]+?)(?:\\?\|([^\]\n]+))?\]\]/g)) {
        const a = body + m.index!
        const b = a + m[0].length
        if (isActive) {
          taken.push([a, b])
          out.push(Decoration.mark({ class: "cm-wikilink-src" }).range(line.from + a, line.from + b))
        } else {
          const label = m[3] ?? m[2].replace(/#\^?/, " › ")
          const image = m[1] === "!" && IMAGE.test(m[2].split("#")[0])
          const widget = image ? new ImageWidget(m[2].split("#")[0]) : m[1] === "!" ? new EmbedWidget(m[2]) : new LinkWidget(m[2], label, false)
          replace(a, b, Decoration.replace({ widget }))
        }
      }

      for (const m of content.matchAll(/\$(?=\S)((?:\\\$|[^$\n])*?\S|\S)\$/g)) {
        if (content[m.index! - 1] === "$" || content[m.index! + m[0].length] === "$") continue
        const a = body + m.index!
        const b = a + m[0].length
        if (isActive) taken.push([a, b])
        else replace(a, b, Decoration.replace({ widget: new MathWidget(m[1], false) }))
      }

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
      if (d) out.push(delimMark.range(line.from + body + d.index, line.from + body + d.index + d.delim.length))

      for (const m of masked.matchAll(/(^|\s)(#[\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu)) {
        const a = body + m.index! + m[1].length
        if (free(a, a + m[2].length)) out.push(Decoration.mark({ class: "cm-tag", attributes: { "data-tag": m[2].slice(1) } }).range(line.from + a, line.from + a + m[2].length))
      }

      for (const m of masked.matchAll(/==(?=\S)([^=\n]*?\S)==/g)) {
        const a = body + m.index!
        const b = a + m[0].length
        if (!free(a, b)) continue
        if (!isActive) {
          replace(a, a + 2, hide)
          replace(b - 2, b, hide)
        }
        out.push(Decoration.mark({ class: "cm-highlight" }).range(line.from + a, line.from + b))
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
                if (url) out.push(Decoration.mark({ class: "cm-mdlink", attributes: { "data-href": state.sliceDoc(url.from, url.to).replace(/^<|>$/g, "") } }).range(marks[0].to, marks[1].from))
              }
              return false
            }
          },
        })
      }

      const badge = badges.get(n - 1)
      if (badge && !isActive) {
        // After a formula it would take a line of its own.
        const last = starting.find((f) => f.end > line.to || /^\s*(\^\S+\s*)?$/.test(text.slice(f.end - line.from)))
        out.push(Decoration.widget({ widget: new BadgeWidget(badge), side: 1 }).range(last?.start ?? line.to))
      }
    }
  }
  return Decoration.set(out, true)
}

export const livePreview = ViewPlugin.fromClass(
  class {
    ids: Set<number>
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.ids = idLines(view.state)
      this.decorations = build(view, this.ids)
    }
    update(u: ViewUpdate) {
      if (u.docChanged) this.ids = idLines(u.state)
      const badges = u.transactions.some((t) => t.effects.some((e) => e.is(setBadges) || e.is(foldEffect) || e.is(unfoldEffect)))
      if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || badges) this.decorations = build(u.view, this.ids)
    }
  },
  {
    decorations: (v) => v.decorations,
    eventHandlers: {
      mousedown(e, view) {
        const el = e.target as HTMLElement
        const go = view.state.facet(linkHandler)
        const mod = e.metaKey || e.ctrlKey
        if (e.button === 2) return false
        const place = mod || e.button === 1 ? "tab" : e.shiftKey ? "side" : "here"
        const link = el.closest<HTMLElement>(".cm-wikilink")
        if (link?.dataset.target) {
          e.preventDefault()
          go(link.dataset.target, place)
          return true
        }
        const md = el.closest<HTMLElement>(".cm-mdlink")
        if (md?.dataset.href) {
          e.preventDefault()
          go(md.dataset.href, place, true)
          return true
        }
        const tag = el.closest<HTMLElement>(".cm-tag")
        if (tag?.dataset.tag && (mod || !activeLines(view.state, view.hasFocus).has(view.state.doc.lineAt(view.posAtDOM(tag)).number))) {
          e.preventDefault()
          go(`#${tag.dataset.tag}`, place)
          return true
        }
        if (mod && el.closest(".cm-wikilink-src")) {
          const pos = view.posAtCoords({ x: e.clientX, y: e.clientY })
          const line = pos === null ? null : view.state.doc.lineAt(pos)
          if (line && pos !== null) {
            for (const m of line.text.matchAll(/!?\[\[([^\]|\n]+?)(?:\\?\|[^\]\n]+)?\]\]/g)) {
              if (pos - line.from >= m.index! && pos - line.from <= m.index! + m[0].length) {
                e.preventDefault()
                go(m[1], place)
                return true
              }
            }
          }
        }
        if (el.classList.contains("cm-bullet")) {
          bulletDown(e, view, el)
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
