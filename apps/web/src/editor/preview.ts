import { findDelimiter, hasCloze, maskInline } from "@fermate/core"
import { foldEffect, foldedRanges, syntaxTree, unfoldEffect } from "@codemirror/language"
import { type EditorState, Facet, Prec, type Range, StateEffect, StateField } from "@codemirror/state"
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view"
import { api } from "../lib/api"
import { base } from "../lib/base"
import { IMAGE, linkLabel, renderNote } from "../lib/render"
import { MathWidget, readNote } from "./blocks"
import { propertiesEnd } from "./head"
import { idLines } from "./ids"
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
    head.textContent = linkLabel(this.target)
    const body = document.createElement("div")
    body.className = "cm-embed-body card-body"
    box.append(head, body)
    api.preview(this.target, view.state.facet(notePath)).then(
      (p) => {
        body.innerHTML = renderNote(p.markdown)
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
  constructor(readonly folded: boolean) {
    super()
  }
  eq(o: BulletWidget) {
    return o.folded === this.folded
  }
  toDOM() {
    const el = document.createElement("span")
    el.className = `cm-bullet${this.folded ? " cm-bullet-folded" : ""}`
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

/** Takes the place of the spaces in front of an item. The line says how deep it is. */
class IndentWidget extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    return Object.assign(document.createElement("span"), { className: "cm-indent" })
  }
}

/** Between question and answer. It points to the side that a card asks for, and down if the answer stands below. */
const ARROWS: Record<string, string> = { ">>": "→", "<<": "←", "<>": "↔", "::": "↔", ";;": "→", ">>>": "↓", ">>1.": "↓", ";;;": "↓", "<<<": "↑", "<><": "↕", ":::": "↕" }

class ArrowWidget extends WidgetType {
  constructor(readonly delim: string) {
    super()
  }
  eq(o: ArrowWidget) {
    return o.delim === this.delim
  }
  toDOM() {
    return Object.assign(document.createElement("span"), { className: "arr", textContent: ARROWS[this.delim] })
  }
  ignoreEvent() {
    return false
  }
}

class BadgeWidget extends WidgetType {
  constructor(readonly badge: CardBadge) {
    super()
  }
  eq(o: BadgeWidget) {
    return o.badge.text === this.badge.text
  }
  toDOM() {
    const el = document.createElement("span")
    el.className = "cm-badge"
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
const cardLine = Decoration.line({ class: "cm-card" })
const clozeMark = Decoration.mark({ class: "cm-cloze", inclusive: true })
const markMark = Decoration.mark({ class: "cm-mark" })
const blankLine = Decoration.line({ class: "cm-blank" })
const ruleLine = Decoration.line({ class: "cm-rule" })
const fmLine = Decoration.line({ class: "cm-frontmatter" })
const fmFirst = Decoration.line({ class: "cm-frontmatter cm-frontmatter-first" })
const fmLast = Decoration.line({ class: "cm-frontmatter cm-frontmatter-last" })
const codeLine = Decoration.line({ class: "cm-codeblock" })
const fenceLine = Decoration.line({ class: "cm-codeblock cm-fence" })
const lastFenceLine = Decoration.line({ class: "cm-codeblock cm-fence cm-fence-end" })

/** With one space only. Behind the second one there is already text, where the cursor can stand. */
const ITEM = /^(\s*)([-*+])(\s)/
const ORDERED = /^(\s*)(\d+[.)])(\s+)/
const FENCE = /^(\s*(?:[-*+]\s+)?)(?:```+|~~~+)/
const QUOTE = /^\s*>\s?(?:\[![\w-]+\][+-]?\s*(?=\S))?/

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

/** How many items the item in each line is in, by the number of the line. */
const depths = (state: EditorState): Map<number, number> => {
  const { blocks } = readNote(state.doc)
  const own: number[] = []
  const out = new Map<number, number>()
  blocks.forEach((b, i) => {
    const up = b.parent >= 0 && blocks[b.parent].kind === "item" ? own[b.parent] + 1 : 0
    own[i] = up
    if (b.kind === "item") out.set(b.line + 1, up)
  })
  return out
}

interface Drawn {
  text: DecorationSet
  /** The colour behind gaps. It goes around everything else, so that nothing cuts it into pieces. */
  gaps: DecorationSet
}

function build(view: EditorView, ids: Set<number>, depth: Map<number, number>): Drawn {
  const { state } = view
  const out: Range<Decoration>[] = []
  const gaps: Range<Decoration>[] = []
  const active = activeLines(state, view.hasFocus)
  const fmEnd = propertiesEnd(state.doc)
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
        out.push((n === 1 ? fmFirst : n === fmEnd ? fmLast : fmLine).range(line.from))
        continue
      }
      // Only what is before, between and after formulas is text.
      const inside = math.find((f) => f.start < line.from && f.end > line.from)
      if (inside && inside.end >= line.to) continue
      const node = tree.resolveInner(line.from, 1)
      let code: typeof node | null = node
      while (code && code.name !== "FencedCode" && code.name !== "CodeBlock") code = code.parent
      const isActive = active.has(n)
      if (code) {
        const fence = FENCE.exec(text)
        out.push((!fence ? codeLine : code.from >= line.from ? fenceLine : lastFenceLine).range(line.from))
        if (fence && !isActive) out.push(hide.range(line.from + fence[1].length, line.from + fence[0].length))
        continue
      }
      if (!inside && !text.trim()) {
        out.push(blankLine.range(line.from))
        continue
      }
      if (node.name === "HorizontalRule" && !isActive) {
        out.push(ruleLine.range(line.from), hide.range(line.from, line.to))
        continue
      }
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
        else out.push(markMark.range(line.from, line.from + heading[1].length))
      }
      const quote = !inside && QUOTE.exec(text)
      if (quote) {
        out.push(Decoration.line({ class: quote[0].includes("[!") ? "cm-quote cm-quote-title" : "cm-quote" }).range(line.from))
        if (!isActive) replace(0, quote[0].length, hide)
      }

      let body = inside ? inside.end - line.from : 0
      if (body) taken.push([0, body])
      const item = !inside && ITEM.exec(text)
      const ordered = !inside && !item && ORDERED.exec(text)
      const indent = item || ordered
      if (indent) {
        body = indent[0].length
        const deep = depth.get(n) ?? 0
        if (indent[1]) replace(0, indent[1].length, Decoration.replace({ widget: new IndentWidget() }))
        out.push(Decoration.line({ class: "cm-item", attributes: { style: `--depth: ${deep}` } }).range(line.from))
      }
      if (item) {
        let isFolded = false
        folded.between(line.to, line.to + 1, (a) => {
          if (a === line.to) isFolded = true
        })
        replace(item[1].length, body, Decoration.replace({ widget: new BulletWidget(isFolded) }))
        const task = /^\[( |x|X)\]\s/.exec(text.slice(body))
        if (task) {
          const done = task[1] !== " "
          replace(body, body + task[0].length, Decoration.replace({ widget: new CheckboxWidget(done) }))
          if (done && body + 4 < text.length) out.push(Decoration.mark({ class: "cm-task-text" }).range(line.from + body + 4, line.to))
          body += task[0].length
        }
      } else if (ordered) {
        out.push(Decoration.mark({ class: "cm-number" }).range(line.from + ordered[1].length, line.from + body))
      }

      const content = open ? text.slice(body, open.start - line.from) : text.slice(body)
      const masked = maskInline(content)

      const idm = ids.has(n) && /\s\^([A-Za-z0-9-]+)\s*$/.exec(content)
      if (idm) replace(body + idm.index, text.length, hide)

      for (const m of content.matchAll(/(!?)\[\[([^\]|\n]+?)(?:\\?\|([^\]\n]+))?\]\]/g)) {
        const a = body + m.index!
        const b = a + m[0].length
        if (isActive) {
          taken.push([a, b])
          out.push(Decoration.mark({ class: "cm-wikilink-src" }).range(line.from + a, line.from + b))
        } else {
          const label = m[3] ?? linkLabel(m[2])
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

      const isCloze = hasCloze(content)
      if (isCloze) {
        out.push(cardLine.range(line.from))
        for (const m of masked.matchAll(/\{\{(?:c\d+::)?/g)) {
          const open = body + m.index!
          const close = text.indexOf("}}", open)
          if (close < 0) continue
          if (!isActive) {
            replace(open, open + m[0].length, hide)
            replace(close, close + 2, hide)
          }
          gaps.push(clozeMark.range(line.from + open, line.from + close + 2))
        }
      }

      const d = !isCloze && findDelimiter(content)
      if (d) {
        const end = idm ? idm.index : content.trimEnd().length
        const answer = d.index + d.delim.length
        const below = d.delim.length > 2 || (depth.get(n + 1) ?? 0) > (depth.get(n) ?? 0)
        const isCard = content.slice(0, d.index).trim() && (below || content.slice(answer, end).trim())
        // Only what the parser takes for a card looks like one.
        if (isCard) out.push(cardLine.range(line.from))
        if (isCard && !isActive) {
          const [before, after] = [content.slice(0, d.index).trimEnd().length, content.slice(answer).search(/\S|$/)]
          replace(body + before, body + Math.min(answer + after, Math.max(end, answer)), Decoration.replace({ widget: new ArrowWidget(d.delim) }))
        } else out.push(delimMark.range(line.from + body + d.index, line.from + body + answer))
      }

      for (const m of masked.matchAll(/(^|\s)(#[\p{L}\p{N}_][\p{L}\p{N}\p{M}_/-]*)/gu)) {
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
  return { text: Decoration.set(out, true), gaps: Decoration.set(gaps, true) }
}

export const livePreview = ViewPlugin.fromClass(
  class {
    ids: Set<number>
    depths: Map<number, number>
    drawn: Drawn
    constructor(view: EditorView) {
      this.ids = idLines(view.state)
      this.depths = depths(view.state)
      this.drawn = build(view, this.ids, this.depths)
    }
    update(u: ViewUpdate) {
      if (u.docChanged) {
        this.ids = idLines(u.state)
        this.depths = depths(u.state)
      }
      const badges = u.transactions.some((t) => t.effects.some((e) => e.is(setBadges) || e.is(foldEffect) || e.is(unfoldEffect)))
      // The end of a long note is read a little later than it is shown.
      if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || badges || syntaxTree(u.startState) !== syntaxTree(u.state)) this.drawn = build(u.view, this.ids, this.depths)
    }
  },
  {
    decorations: (v) => v.drawn.text,
    provide: (plugin) => Prec.lowest(EditorView.decorations.of((view) => view.plugin(plugin)?.drawn.gaps ?? Decoration.none)),
    eventHandlers: {
      // A link in a table or an embedded note has an address of its own, which leads nowhere.
      click(e) {
        if ((e.target as HTMLElement).closest("[data-wikilink]")) e.preventDefault()
      },
      mousedown(e, view) {
        const el = e.target as HTMLElement
        const go = view.state.facet(linkHandler)
        const mod = e.metaKey || e.ctrlKey
        if (e.button === 2) return false
        const place = mod || e.button === 1 ? "tab" : e.shiftKey ? "side" : "here"
        const link = el.closest<HTMLElement>("[data-target], [data-wikilink]")
        if (link) {
          e.preventDefault()
          go(link.dataset.target ?? link.dataset.wikilink!, place)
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

/** When a card comes again, in a word or two. */
export function badgeFor(state: number, due: string | undefined, locale: string, labels: { new: string; due: string }): string {
  if (state === 0 || !due) return labels.new
  const ms = new Date(due).getTime() - Date.now()
  if (ms <= 0) return labels.due
  const days = Math.max(1, Math.round(ms / 86_400_000))
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day")
}
