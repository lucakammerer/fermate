import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete"
import { searchPanelOpen } from "@codemirror/search"
import { EditorSelection, type EditorState, StateField } from "@codemirror/state"
import { type Command, EditorView, type Tooltip, keymap, showTooltip } from "@codemirror/view"
import { api } from "../lib/api"
import { tell } from "../lib/dialog"

export interface EditorEnv {
  path: string
  t: (k: string) => string
  /** Puts words into the note after its editor was closed, at a place in the last text of that one. */
  insertLater: (last: EditorState, at: number, text: string) => void
}

const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

const MARKER = /^(\s*)(?:[-*+]\s+(?:\[.\]\s+)?|\d+[.)]\s+|#{1,6}\s+|>\s?)?/

function setPrefix(view: EditorView, from: number, to: number, prefix: string) {
  const line = view.state.doc.lineAt(from)
  const m = MARKER.exec(line.text)!
  const rest = line.text.slice(m[0].length, from - line.from) + line.text.slice(to - line.from)
  const text = `${m[1]}${prefix}${rest}`
  view.dispatch({ changes: { from: line.from, to: line.to, insert: text }, selection: EditorSelection.cursor(line.from + text.length), userEvent: "input" })
}

export function insert(view: EditorView, from: number, to: number, text: string, cursor = text.length) {
  view.dispatch({ changes: { from, to, insert: text }, selection: EditorSelection.cursor(from + cursor), userEvent: "input" })
}

function delimiter(d: string) {
  return (view: EditorView, from: number, to: number) => {
    const line = view.state.doc.lineAt(from)
    let start = from
    while (start > line.from && view.state.sliceDoc(start - 1, start) === " ") start--
    insert(view, start, to, ` ${d} `)
  }
}

function childAnswer(view: EditorView, from: number, to: number, delim: string) {
  const line = view.state.doc.lineAt(from)
  const indent = /^\s*/.exec(line.text)![0]
  const start = line.from + line.text.slice(0, from - line.from).trimEnd().length
  insert(view, start, to, ` ${delim}\n${indent}  - `)
}

function pickImage(env: EditorEnv, view: EditorView, from: number, to: number) {
  view.dispatch({ changes: { from, to, insert: "" } })
  const input = document.createElement("input")
  input.type = "file"
  input.accept = "image/*,application/pdf"
  input.onchange = () => void uploadFiles(env, view, [...(input.files ?? [])], view.state.selection.main.head)
  input.click()
}

/** Where files go that are still on their way, while the text around changes. */
const places = new Set<{ view: EditorView; at: number }>()
const followPlaces = EditorView.updateListener.of((u) => {
  for (const p of places) if (p.view === u.view) p.at = u.changes.mapPos(p.at)
})

async function uploadFiles(env: EditorEnv, view: EditorView, files: File[], at: number) {
  const place = { view, at }
  places.add(place)
  const links: string[] = []
  try {
    for (const f of files) links.push(`![[${(await api.upload(f)).path.split("/").pop()}]]`)
  } catch (e) {
    tell(e as Error)
  }
  places.delete(place)
  if (!links.length) return
  const text = links.join("\n")
  if (!view.dom.isConnected) return env.insertLater(view.state, place.at, text)
  const isThere = view.state.selection.main.head === place.at
  view.dispatch({ changes: { from: place.at, insert: text }, selection: isThere ? EditorSelection.cursor(place.at + text.length) : undefined, userEvent: "input" })
}

let templateCache: { at: number; list: Promise<{ path: string; title: string }[]> } | undefined

export function loadTemplates() {
  if (!templateCache || Date.now() - templateCache.at > 30_000) templateCache = { at: Date.now(), list: api.templates().catch(() => []) }
  return templateCache.list
}

/** Puts the text of a template in the place of what is there. */
export async function insertTemplate(view: EditorView, template: string, note: string, from: number, to: number) {
  const { content } = await api.file(template)
  const now = new Date()
  const filled = content
    .replace(/\{\{\s*date\s*\}\}/g, today())
    .replace(/\{\{\s*time\s*\}\}/g, `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`)
    .replace(/\{\{\s*title\s*\}\}/g, note.split("/").pop()!.replace(/\.md$/i, ""))
  insert(view, from, to, filled)
}

export function slashCompletion(env: EditorEnv) {
  void loadTemplates()
  const t = env.t
  type Item = [label: string, keywords: string, run: (v: EditorView, from: number, to: number) => void, detail?: string]
  const items: Item[] = [
    [t("slashH1"), "h1 heading title", (v, f, to) => setPrefix(v, f, to, "# ")],
    [t("slashH2"), "h2 heading", (v, f, to) => setPrefix(v, f, to, "## ")],
    [t("slashH3"), "h3 heading", (v, f, to) => setPrefix(v, f, to, "### ")],
    [t("slashBullet"), "bullet list item", (v, f, to) => setPrefix(v, f, to, "- ")],
    [t("slashNumbered"), "numbered ordered list", (v, f, to) => setPrefix(v, f, to, "1. ")],
    [t("slashTodo"), "todo task checkbox", (v, f, to) => setPrefix(v, f, to, "- [ ] ")],
    [t("slashQuote"), "quote", (v, f, to) => setPrefix(v, f, to, "> ")],
    [t("slashCard"), "card flashcard forward basic >>", delimiter(">>"), ">>"],
    [t("slashBoth"), "card both reverse vocabulary <>", delimiter("<>"), "<>"],
    [t("slashConcept"), "concept definition ::", delimiter("::"), "::"],
    [t("slashDescriptor"), "descriptor property ;;", delimiter(";;"), ";;"],
    [t("slashMulti"), "multiline card answer list >>>", (v, f, to) => childAnswer(v, f, to, ">>>"), ">>>"],
    [t("slashListAnswer"), "list answer ordered >>1.", (v, f, to) => childAnswer(v, f, to, ">>1."), ">>1."],
    [t("slashCloze"), "cloze gap fill blank", (v, f, to) => insert(v, f, to, "{{}}", 2), "{{ }}"],
    [t("slashMath"), "math latex katex inline", (v, f, to) => insert(v, f, to, "$$", 1), "$x$"],
    [t("slashMathBlock"), "math block display equation", (v, f, to) => insert(v, f, to, "$$\n\n$$", 3), "$$"],
    [t("slashCode"), "code block fence", (v, f, to) => insert(v, f, to, "```\n\n```", 4), "```"],
    [t("slashTable"), "table grid", (v, f, to) => insert(v, f, to, "| A | B |\n| --- | --- |\n|  |  |", 26)],
    [t("slashDivider"), "divider rule line", (v, f, to) => insert(v, f, to, "---\n")],
    [t("slashLink"), "link note wikilink", (v, f, to) => insert(v, f, to, "[[", 2), "[["],
    [t("slashBlockRef"), "block reference portal", (v, f, to) => insert(v, f, to, "((", 2), "(("],
    [t("slashDate"), "date today daily", (v, f, to) => insert(v, f, to, `[[${today()}]]`)],
    [t("slashImage"), "image upload file picture pdf", (v, f, to) => pickImage(env, v, f, to)],
  ]
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const m = ctx.matchBefore(/(?:^|[\s(])\/[\p{L}\d-]*$/u)
    // Between words a slash is only a slash, until a letter follows.
    const isAlone = m?.text.endsWith("/") && ctx.state.doc.lineAt(m.from).text.slice(0, m.from - ctx.state.doc.lineAt(m.from).from).replace(MARKER, "").trim()
    if (!m || isAlone) return null
    const from = m.from + (m.text.startsWith("/") ? 0 : 1)
    const templates = await loadTemplates()
    type Option = Completion & { keywords?: string }
    const options: Option[] = [
      ...items.map(([label, keywords, run, detail]): Option => ({ label, detail, keywords, type: "keyword", apply: (v, _c, _f, to) => run(v, from, to) })),
      ...templates.map(
        (tpl): Option => ({
          label: `${t("slashTemplate")}: ${tpl.title}`,
          type: "text",
          apply: (v, _c, _f, to) => void insertTemplate(v, tpl.path, env.path, from, to),
        }),
      ),
    ]
    const query = m.text.slice(m.text.indexOf("/") + 1).toLowerCase()
    const filtered = query ? options.filter((o) => `${o.label} ${o.keywords ?? ""}`.toLowerCase().includes(query)) : options
    return { from: ctx.pos, options: filtered, filter: false }
  }
}

export function blockRefCompletion() {
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const m = ctx.matchBefore(/\(\([^()\n]*$/)
    if (!m || m.text.length < 4) return null
    const hits = await api.search(m.text.slice(2), 15).catch(() => [])
    return {
      from: m.from,
      filter: false,
      options: hits
        .map((h) => ({
          label: h.snippet.replace(/\[\[\[|\]\]\]/g, "").replace(/^[-*+]\s+/, "").slice(0, 90),
          detail: h.title,
          type: "text",
          apply: (view: EditorView, _c: Completion, from: number, to: number) =>
            void (h.blockId ? Promise.resolve({ id: h.blockId }) : api.blockref(h.path, h.line)).then(({ id }) => {
              const name = h.path.split("/").pop()!.replace(/\.md$/i, "")
              const end = view.state.sliceDoc(to, to + 2) === "))" ? to + 2 : to
              insert(view, from, end, `[[${name}#^${id}]]`)
            }),
        })),
    }
  }
}

function wrap(open: string, close = open): Command {
  return (view) => {
    view.dispatch(
      view.state.changeByRange((r) => {
        const doc = view.state.doc
        const before = doc.sliceString(r.from - open.length, r.from)
        const after = doc.sliceString(r.to, r.to + close.length)
        if (r.empty && before !== open && after === close) return { range: EditorSelection.cursor(r.to + close.length) }
        if (before === open && after === close) {
          return {
            changes: [
              { from: r.from - open.length, to: r.from },
              { from: r.to, to: r.to + close.length },
            ],
            range: EditorSelection.range(r.from - open.length, r.to - open.length),
          }
        }
        return {
          changes: [
            { from: r.from, insert: open },
            { from: r.to, insert: close },
          ],
          range: EditorSelection.range(r.from + open.length, r.to + open.length),
        }
      }),
      { userEvent: "input" },
    )
    view.focus()
    return true
  }
}

const bold = wrap("**")
const italic = wrap("*")
const highlight = wrap("==")
const code = wrap("`")
const cloze = wrap("{{", "}}")
const link = wrap("[[", "]]")

export const formatKeymap = keymap.of([
  { key: "Mod-b", run: bold },
  { key: "Mod-i", run: italic },
  { key: "Mod-Shift-h", run: highlight },
  { key: "Mod-e", run: code },
  { key: "Mod-Shift-c", run: cloze },
])

const MARKS: [label: string, name: string, keys: string, run: Command][] = [
  ["B", "markBold", "Mod-B", bold],
  ["I", "markItalic", "Mod-I", italic],
  ["", "markHighlight", "Mod-Shift-H", highlight],
  ["", "slashCloze", "Mod-Shift-C", cloze],
  ["", "markCode", "Mod-E", code],
  ["", "link", "", link],
]
const mod = typeof navigator !== "undefined" && /Mac|iP/.test(navigator.platform) ? "⌘" : "Ctrl "

/** What can be done with the selected words. A finger selects with a menu of its own above them, so it stands below. */
export function formatToolbar(t: EditorEnv["t"]) {
  const toolbar = (state: EditorState): Tooltip | null => {
    const r = state.selection.main
    if (r.empty || searchPanelOpen(state) || state.selection.ranges.length > 1 || state.doc.lineAt(r.from).number !== state.doc.lineAt(r.to).number) return null
    return {
      pos: r.from,
      above: !matchMedia("(pointer: coarse)").matches,
      strictSide: true,
      arrow: false,
      create: (view) => {
        const dom = document.createElement("div")
        dom.className = "cm-format"
        for (const [label, name, keys, run] of MARKS) {
          const b = document.createElement("button")
          b.textContent = label || t(name)
          if (label) b.setAttribute("aria-label", t(name))
          b.dataset.mark = name
          b.title = `${t(name)} ${keys.replace("Mod-", mod).replace("Shift-", "⇧")}`.trim()
          b.onmousedown = (e) => {
            e.preventDefault()
            run(view)
          }
          dom.append(b)
        }
        return { dom }
      },
    }
  }
  return StateField.define<Tooltip | null>({
    create: () => null,
    // Not above words that the app has selected.
    update: (v, tr) => (tr.docChanged || tr.selection ? (v || tr.isUserEvent("select") ? toolbar(tr.state) : null) : v),
    provide: (f) => showTooltip.from(f),
  })
}

const takeFiles = (env: EditorEnv) => EditorView.domEventHandlers({
  paste(e, view) {
    const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"))
    if (!files.length) return false
    e.preventDefault()
    void uploadFiles(env, view, files, view.state.selection.main.head)
    return true
  },
  drop(e, view) {
    const files = [...(e.dataTransfer?.files ?? [])]
    if (!files.length) return false
    e.preventDefault()
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head
    void uploadFiles(env, view, files, pos)
    return true
  },
})

export const pasteFiles = (env: EditorEnv) => [followPlaces, takeFiles(env)]
