import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete"
import { EditorSelection, type EditorState, StateField } from "@codemirror/state"
import { type Command, EditorView, type Tooltip, keymap, showTooltip } from "@codemirror/view"
import { api } from "../lib/api"
import { tell } from "../lib/dialog"

export interface EditorEnv {
  path: string
  t: (k: string) => string
}

const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

const MARKER = /^(\s*)(?:[-*+]\s+(?:\[.\]\s+)?|\d+[.)]\s+|#{1,6}\s+|>\s?)?/

function setPrefix(view: EditorView, from: number, to: number, prefix: string) {
  const line = view.state.doc.lineAt(from)
  const m = MARKER.exec(line.text)!
  const rest = line.text.slice(m[0].length).replace(line.text.slice(from - line.from, to - line.from), "")
  const text = `${m[1]}${prefix}${rest}`
  view.dispatch({ changes: { from: line.from, to: line.to, insert: text }, selection: EditorSelection.cursor(line.from + text.length), userEvent: "input" })
}

function insert(view: EditorView, from: number, to: number, text: string, cursor = text.length) {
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
  const before = line.text.slice(0, from - line.from).replace(/\s+$/, "")
  const text = `${before} ${delim}\n${indent}  - `
  view.dispatch({ changes: { from: line.from, to: Math.max(to, line.to), insert: text }, selection: EditorSelection.cursor(line.from + text.length), userEvent: "input" })
}

function pickImage(view: EditorView, from: number, to: number) {
  view.dispatch({ changes: { from, to, insert: "" } })
  const input = document.createElement("input")
  input.type = "file"
  input.accept = "image/*,application/pdf"
  input.onchange = () => void uploadFiles(view, [...(input.files ?? [])], view.state.selection.main.head)
  input.click()
}

async function uploadFiles(view: EditorView, files: File[], at: number) {
  const links: string[] = []
  try {
    for (const f of files) links.push(`![[${(await api.upload(f)).path.split("/").pop()}]]`)
  } catch (e) {
    tell(e as Error)
  }
  if (links.length) insert(view, at, at, links.join("\n"))
}

let templateCache: { at: number; list: Promise<{ path: string; title: string }[]> } | undefined

function loadTemplates() {
  if (!templateCache || Date.now() - templateCache.at > 30_000) templateCache = { at: Date.now(), list: api.templates().catch(() => []) }
  return templateCache.list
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
    [t("slashImage"), "image upload file picture pdf", pickImage],
  ]
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const m = ctx.matchBefore(/(?:^|[\s(])\/[\p{L}\d-]*$/u)
    if (!m) return null
    const from = m.from + (m.text.startsWith("/") ? 0 : 1)
    const templates = await loadTemplates()
    type Option = Completion & { keywords?: string }
    const options: Option[] = [
      ...items.map(([label, keywords, run, detail]): Option => ({ label, detail, keywords, type: "keyword", apply: (v, _c, _f, to) => run(v, from, to) })),
      ...templates.map(
        (tpl): Option => ({
          label: `${t("slashTemplate")}: ${tpl.title}`,
          type: "text",
          apply: (v, _c, _f, to) =>
            void api.file(tpl.path).then(({ content }) => {
              const now = new Date()
              const filled = content
                .replace(/\{\{\s*date\s*\}\}/g, today())
                .replace(/\{\{\s*time\s*\}\}/g, `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`)
                .replace(/\{\{\s*title\s*\}\}/g, env.path.split("/").pop()!.replace(/\.md$/i, ""))
              insert(v, from, to, filled)
            }),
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

function toolbar(state: EditorState): Tooltip | null {
  const r = state.selection.main
  if (r.empty || state.selection.ranges.length > 1 || state.doc.lineAt(r.from).number !== state.doc.lineAt(r.to).number) return null
  return {
    pos: r.from,
    above: true,
    strictSide: true,
    arrow: false,
    create: (view) => {
      const dom = document.createElement("div")
      dom.className = "cm-format"
      const buttons: [string, string, Command][] = [
        ["B", "Mod-B", bold],
        ["I", "Mod-I", italic],
        ["==", "Mod-Shift-H", highlight],
        ["</>", "Mod-E", code],
        ["{{ }}", "Mod-Shift-C", cloze],
        ["[[ ]]", "", link],
      ]
      for (const [label, keys, cmd] of buttons) {
        const b = document.createElement("button")
        b.textContent = label
        b.title = keys
        b.onmousedown = (e) => {
          e.preventDefault()
          cmd(view)
        }
        dom.append(b)
      }
      return { dom }
    },
  }
}

export const formatToolbar = StateField.define<Tooltip | null>({
  create: toolbar,
  update: (v, tr) => (tr.docChanged || tr.selection ? toolbar(tr.state) : v),
  provide: (f) => showTooltip.from(f),
})

export const pasteImages = EditorView.domEventHandlers({
  paste(e, view) {
    const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"))
    if (!files.length) return false
    e.preventDefault()
    void uploadFiles(view, files, view.state.selection.main.head)
    return true
  },
  drop(e, view) {
    const files = [...(e.dataTransfer?.files ?? [])]
    if (!files.length) return false
    e.preventDefault()
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head
    void uploadFiles(view, files, pos)
    return true
  },
})
