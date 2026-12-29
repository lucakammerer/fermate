import { autocompletion, clearSnippet, closeBrackets, closeBracketsKeymap, nextSnippetField, prevSnippetField, snippetKeymap } from "@codemirror/autocomplete"
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands"
import { insertNewlineContinueMarkupCommand, markdown, markdownKeymap, markdownLanguage } from "@codemirror/lang-markdown"
import { codeFolding, foldKeymap, indentUnit, syntaxHighlighting } from "@codemirror/language"
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search"
import { EditorState, type Extension } from "@codemirror/state"
import { EditorView, drawSelection, keymap, tooltips } from "@codemirror/view"
import { languages } from "@codemirror/language-data"
import { blockWidgets } from "./blocks"
import { type EditorEnv, blockRefCompletion, formatKeymap, formatToolbar, pasteFiles, slashCompletion } from "./commands"
import { head } from "./head"
import { linkPreview } from "./hover"
import { keepIds } from "./ids"
import { type LinkName, frontmatter, linkCompletion, outliner } from "./outliner"
import { type LinkHandler, badgeField, linkHandler, livePreview, notePath } from "./preview"
import { highlight, theme } from "./theme"

/** What the find panel says, and our words for it. */
const PHRASES = [
  ["Find", "findText"],
  ["Replace", "replaceWith"],
  ["next", "next"],
  ["previous", "previous"],
  ["all", "selectAll"],
  ["match case", "matchCase"],
  ["regexp", "regexp"],
  ["by word", "wholeWord"],
  ["replace", "replace"],
  ["replace all", "replaceAll"],
  ["close", "close"],
] as const

export function editorExtensions(opts: {
  indent: string
  names: () => LinkName[]
  placeholder: string
  env: EditorEnv
  onLink: LinkHandler
  /** The cursor wants to go above the text. */
  onUp: () => void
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
    // From the question of a new card to its answer. A phone has no Tab.
    snippetKeymap.of([{ key: "Tab", run: nextSnippetField, shift: prevSnippetField }, { key: "Enter", run: nextSnippetField }, { key: "Escape", run: clearSnippet }]),
    formatToolbar(opts.env.t),
    linkPreview(opts.env.t("notFound")),
    pasteFiles(opts.env),
    search({ top: true }),
    EditorState.phrases.of(Object.fromEntries(PHRASES.map(([phrase, key]) => [phrase, opts.env.t(key)]))),
    // Not cut off by the page, which scrolls.
    tooltips({ parent: document.body }),
    highlightSelectionMatches(),
    badgeField,
    blockWidgets,
    livePreview,
    outliner(),
    keepIds,
    head(opts.placeholder, opts.onUp),
    // In an empty bullet it ends the list, and does not put an empty line above it.
    keymap.of([{ key: "Enter", run: insertNewlineContinueMarkupCommand({ nonTightLists: false }) }, ...markdownKeymap, ...closeBracketsKeymap, ...foldKeymap, ...searchKeymap, ...historyKeymap, ...defaultKeymap]),
    theme,
  ]
}
