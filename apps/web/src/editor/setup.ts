import { autocompletion, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete"
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands"
import { markdown, markdownKeymap, markdownLanguage } from "@codemirror/lang-markdown"
import { HighlightStyle, codeFolding, foldKeymap, indentUnit, syntaxHighlighting } from "@codemirror/language"
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search"
import type { Extension } from "@codemirror/state"
import { EditorView, drawSelection, keymap, placeholder } from "@codemirror/view"
import { tags } from "@lezer/highlight"
import { languages } from "@codemirror/language-data"
import { blockWidgets } from "./blocks"
import { type EditorEnv, blockRefCompletion, formatKeymap, formatToolbar, pasteImages, slashCompletion } from "./commands"
import { linkPreview } from "./hover"
import { frontmatter, linkCompletion, outliner } from "./outliner"
import { badgeField, linkHandler, livePreview, notePath } from "./preview"

const highlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: "760", fontStretch: "112%" },
  { tag: tags.strong, fontWeight: "680" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.link, color: "var(--g-fg)" },
  { tag: tags.url, color: "var(--g-muted)" },
  { tag: [tags.processingInstruction, tags.meta, tags.contentSeparator], color: "var(--g-muted)" },
  { tag: tags.monospace, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "0.88em" },
  { tag: tags.quote, color: "var(--g-muted)" },
  { tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], fontWeight: "700" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--g-muted)", fontStyle: "italic" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "color-mix(in srgb, var(--color-signal) 70%, var(--g-fg))" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--g-fg)", fontWeight: "600" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], textDecoration: "underline", textDecorationColor: "var(--g-line)" },
])

const theme = EditorView.theme({
  "&": { color: "var(--g-fg)", backgroundColor: "transparent", fontSize: "18px" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.62", overflow: "visible" },
  ".cm-content": { padding: "0 0 2rem", caretColor: "var(--color-signal)" },
  ".cm-line": { padding: "0" },
  ".cm-cursor": { borderLeftColor: "var(--color-signal)", borderLeftWidth: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "color-mix(in srgb, var(--color-signal) 22%, transparent) !important" },
  ".cm-h": { fontWeight: "750", fontStretch: "112%", letterSpacing: "-0.02em" },
  ".cm-h1": { fontSize: "2.9em", fontWeight: "820", fontStretch: "125%", letterSpacing: "-0.035em", lineHeight: "0.98", paddingTop: "0.05em", paddingBottom: "0.45em" },
  ".cm-h2": { fontSize: "1.5em", lineHeight: "1.2", paddingTop: "1.1em", paddingBottom: "0.15em" },
  ".cm-h3": { fontSize: "1.2em", lineHeight: "1.3", paddingTop: "0.8em" },
  ".cm-h4, .cm-h5, .cm-h6": { fontSize: "1em", paddingTop: "0.6em" },
  ".cm-bullet": { display: "inline-flex", alignItems: "center", width: "1.2em", height: "1em", verticalAlign: "-0.14em", cursor: "pointer" },
  ".cm-bullet::before": { content: '""', width: "5px", height: "5px", marginLeft: "0.25em", backgroundColor: "var(--g-muted)", opacity: "0.55" },
  ".cm-bullet-card::before": { backgroundColor: "var(--g-fg)", opacity: "1" },
  ".cm-bullet:hover::before": { backgroundColor: "var(--color-signal)", opacity: "1" },
  ".cm-bullet-folded::before": { outline: "1px solid var(--g-muted)", outlineOffset: "2px" },
  ".cm-indent": { display: "inline-block", borderLeft: "1px solid transparent" },
  ".cm-task": { display: "inline-block", width: "0.8em", height: "0.8em", marginRight: "0.45em", verticalAlign: "-0.06em", border: "1.5px solid var(--g-muted)", cursor: "pointer" },
  ".cm-task-done": { backgroundColor: "var(--g-fg)", borderColor: "var(--g-fg)" },
  ".cm-task-text": { color: "var(--g-muted)", textDecoration: "line-through" },
  ".cm-image": { display: "block", maxWidth: "100%", maxHeight: "28rem", margin: "0.5em 0", border: "1px solid var(--g-line)" },
  ".cm-math-block": { padding: "0.4em 0", overflowX: "auto" },
  ".cm-line .cm-math-block": { display: "inline-block", width: "100%", verticalAlign: "top" },
  ".cm-properties": { display: "grid", gridTemplateColumns: "max-content 1fr", gap: "0.1em 1.5em", margin: "0 0 2.2em", fontSize: "14px", color: "var(--g-muted)", cursor: "text" },
  ".cm-properties dt": { fontWeight: "650", fontStretch: "108%" },
  ".cm-properties dd": { margin: "0" },
  ".cm-highlight": { backgroundColor: "color-mix(in srgb, var(--color-signal) 15%, transparent)" },
  ".cm-tag": { color: "var(--g-muted)", cursor: "pointer" },
  ".cm-embed-block": { display: "block", margin: "0.4em 0 0.6em", padding: "0.1em 0 0.1em 1.1em", borderLeft: "2px solid var(--g-line)", fontSize: "16px", lineHeight: "1.55", whiteSpace: "normal" },
  ".cm-embed-title": { display: "inline-block", fontSize: "12px", fontWeight: "650", marginBottom: "0.2em", color: "var(--g-muted)" },
  ".cm-table": { margin: "0.4em 0", fontSize: "15px", overflowX: "auto" },
  ".cm-zoom-crumb": { display: "block", margin: "0 0 0.75em", padding: "0.2em 0", fontSize: "13px", color: "var(--g-muted)", borderBottom: "1px solid var(--g-line)", width: "100%", textAlign: "left", cursor: "pointer" },
  ".cm-format": { display: "flex", backgroundColor: "var(--g-fg)" },
  ".cm-format button": { padding: "0.35em 0.75em", fontSize: "13px", fontWeight: "650", fontFamily: "inherit", color: "var(--g-bg)", cursor: "pointer" },
  ".cm-format button:hover": { color: "var(--color-signal)" },
  ".cm-link-preview": { whiteSpace: "normal", maxWidth: "26rem", maxHeight: "18rem", overflow: "auto", padding: "0.6em 0.9em", fontSize: "14px", lineHeight: "1.5" },
  ".cm-link-preview-title": { fontWeight: "750", fontStretch: "112%", marginBottom: "0.3em" },
  ".cm-tooltip.cm-tooltip-hover": { border: "1px solid var(--g-line)", padding: "0" },
  ".cm-tooltip:has(.cm-format)": { border: "none", padding: "0", backgroundColor: "transparent" },
  ".cm-olmark": { color: "var(--g-muted)" },
  ".cm-delim": { color: "var(--g-muted)", fontWeight: "650" },
  ".cm-cloze": { backgroundColor: "var(--g-wash)", textDecoration: "underline", textDecorationColor: "var(--g-muted)", textDecorationStyle: "dotted", textUnderlineOffset: "4px" },
  ".cm-blockid": { color: "var(--g-muted)", fontSize: "0.8em" },
  ".cm-wikilink, .cm-mdlink": {
    cursor: "pointer",
    textDecoration: "underline",
    textDecorationColor: "var(--g-line)",
    textDecorationThickness: "2px",
    textUnderlineOffset: "4px",
  },
  ".cm-wikilink:hover, .cm-mdlink:hover": { textDecorationColor: "var(--color-signal)" },
  ".cm-embed": { color: "var(--g-muted)" },
  ".cm-wikilink-src": { color: "var(--g-muted)" },
  ".cm-badge": { marginLeft: "0.8em", fontSize: "13px", color: "var(--g-muted)", fontVariantNumeric: "tabular-nums", userSelect: "none", visibility: "hidden" },
  ".cm-line:hover .cm-badge, .cm-badge-due": { visibility: "visible" },
  ".cm-frontmatter": { color: "var(--g-muted)", fontSize: "14px", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" },
  ".cm-codeblock": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "14px", backgroundColor: "var(--g-wash)", paddingLeft: "0.75em !important" },
  ".cm-fence": { color: "var(--g-muted)", fontSize: "12px" },
  ".cm-foldPlaceholder": { background: "transparent", border: "none", color: "var(--g-muted)", padding: "0 0.4em" },
  ".cm-tooltip": { border: "1px solid var(--g-line)", backgroundColor: "var(--g-bg)", color: "var(--g-fg)" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: "var(--g-wash)", color: "var(--g-fg)", borderLeft: "2px solid var(--color-signal)" },
  ".cm-tooltip-autocomplete ul": { fontFamily: "inherit !important", fontSize: "15px", maxHeight: "18em !important" },
  ".cm-tooltip-autocomplete ul li": { padding: "4px 14px !important", borderLeft: "2px solid transparent" },
  ".cm-completionDetail": { color: "var(--g-muted)", fontStyle: "normal", marginLeft: "0.75em", fontSize: "12px" },
  ".cm-panels": { backgroundColor: "var(--g-bg)", color: "var(--g-fg)", borderTop: "1px solid var(--g-line)" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--color-signal) 25%, transparent)" },
  ".cm-placeholder": { color: "var(--g-muted)" },
})

export function editorExtensions(opts: {
  indent: string
  names: () => { label: string; detail: string }[]
  placeholder: string
  env: EditorEnv
  onLink: (target: string, side: boolean, isMarkdown?: boolean) => void
}): Extension[] {
  return [
    notePath.of(opts.env.path),
    linkHandler.of(opts.onLink),
    formatKeymap,
    history(),
    drawSelection(),
    EditorView.lineWrapping,
    indentUnit.of(opts.indent),
    markdown({ base: markdownLanguage, extensions: [frontmatter], codeLanguages: languages, addKeymap: false }),
    syntaxHighlighting(highlight),
    codeFolding({ placeholderText: "…" }),
    closeBrackets(),
    autocompletion({ override: [linkCompletion(opts.names), blockRefCompletion(), slashCompletion(opts.env)], icons: false }),
    formatToolbar,
    linkPreview,
    pasteImages,
    search({ top: true }),
    highlightSelectionMatches(),
    badgeField,
    blockWidgets,
    livePreview,
    outliner(),
    placeholder(opts.placeholder),
    keymap.of([...markdownKeymap, ...closeBracketsKeymap, ...foldKeymap, ...searchKeymap, ...historyKeymap, ...defaultKeymap]),
    theme,
  ]
}
