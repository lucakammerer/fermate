import { HighlightStyle } from "@codemirror/language"
import { EditorView } from "@codemirror/view"
import { tags } from "@lezer/highlight"

const mute = "var(--mute)"
const mono = "var(--mono)"

export const highlight = HighlightStyle.define([
  { tag: tags.strong, fontWeight: "600" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: [tags.url, tags.processingInstruction, tags.meta, tags.contentSeparator, tags.quote], color: mute },
  { tag: tags.monospace, fontFamily: mono, fontSize: "0.88em" },
  { tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword, tags.number, tags.bool, tags.null, tags.atom], fontWeight: "600" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: mute, fontStyle: "italic" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--ok)" },
])

const float = { border: "0", borderRadius: "13px", backgroundColor: "var(--glass)", backdropFilter: "blur(40px) saturate(1.8)", color: "var(--ink)", boxShadow: "var(--shadow)" }
const plain = { appearance: "none", backgroundImage: "none", border: "0", margin: "0" }

/** The text and what opens above it. The rest of the page is in note.css. */
export const theme = EditorView.theme({
  "&": { color: "var(--ink)", backgroundColor: "transparent", fontSize: "16.5px" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.5", overflow: "visible" },
  // Something wide scrolls by itself and does not make the page wider.
  ".cm-content": { padding: "0", minWidth: "0", caretColor: "var(--accent)" },
  ".cm-line": { padding: "2px 0", transition: "background-color 0.35s" },
  // It would make lines higher than their text.
  ".cm-line .cm-widgetBuffer": { height: "0.7em", verticalAlign: "baseline" },
  ".cm-cursor": { borderLeft: "2px solid var(--accent)", marginLeft: "-1px" },
  // In front of the text, because cards and code have a colour of their own behind it.
  ".cm-selectionLayer": { zIndex: "1 !important", pointerEvents: "none" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { background: "color-mix(in srgb, var(--accent) 24%, transparent) !important" },
  ".cm-placeholder": { color: mute },

  ".cm-h": { fontWeight: "600", letterSpacing: "-0.012em", lineHeight: "1.3" },
  ".cm-h1": { fontSize: "25px", fontWeight: "700", letterSpacing: "-0.02em", paddingTop: "14px" },
  ".cm-h2": { fontSize: "21px", paddingTop: "12px" },
  ".cm-h3": { fontSize: "18px", paddingTop: "8px" },
  ".cm-h4, .cm-h5, .cm-h6": { paddingTop: "4px" },
  ".cm-mark": { color: mute, fontWeight: "400", opacity: "0.6" },
  ".cm-blank": { fontSize: "11px", lineHeight: "16px" },
  ".cm-blank:has(.cm-placeholder)": { fontSize: "inherit", lineHeight: "inherit" },

  // The room between two lines is a border, because the editor does not count margins.
  ".cm-item": { marginLeft: "calc(var(--depth) * 26px)", padding: "5px 10px 5px 26px", textIndent: "-16px", border: "solid transparent", borderWidth: "1px 0", borderRadius: "10px", backgroundClip: "padding-box", transition: "background-color 0.35s, margin 0.4s var(--sp)" },
  ".cm-card": { backgroundColor: "var(--tint)" },
  // Words that become a card stay where they are.
  ".cm-card:not(.cm-item)": { margin: "0 -10px", padding: "5px 10px", borderRadius: "9px" },
  ".cm-bullet": { position: "relative", display: "inline-block", width: "16px", height: "1.5em", verticalAlign: "top", cursor: "pointer" },
  ".cm-bullet::before": { content: '""', position: "absolute", left: "0", top: "10px", width: "5px", height: "5px", borderRadius: "9px", backgroundColor: mute, opacity: "0.55", transition: "background-color 0.3s, transform 0.4s var(--sp), opacity 0.3s" },
  ".cm-bullet:hover::before": { opacity: "1", backgroundColor: "var(--ink)" },
  ".cm-card .cm-bullet::before": { opacity: "1", backgroundColor: "var(--accent)", transform: "scale(1.25)" },
  ".cm-bullet-folded::before": { opacity: "1", boxShadow: "0 0 0 4px var(--press)" },
  ".cm-number": { display: "inline-block", minWidth: "22px", marginLeft: "-6px", textIndent: "0", color: mute, fontVariantNumeric: "tabular-nums" },
  ".cm-card .cm-number": { color: "var(--accent)" },
  ".cm-task": { display: "inline-grid", placeItems: "center", width: "16px", height: "16px", margin: "4px 8px 0 0", verticalAlign: "top", textIndent: "0", border: "1.5px solid var(--mute)", borderRadius: "5px", cursor: "pointer" },
  ".cm-task-done": { backgroundColor: "var(--ink)", borderColor: "var(--ink)" },
  ".cm-task-done::after": { content: '""', width: "8px", height: "4px", margin: "-2px 0 0", borderLeft: "1.6px solid var(--panel)", borderBottom: "1.6px solid var(--panel)", rotate: "-45deg" },
  ".cm-task-text": { color: mute, textDecoration: "line-through" },

  ".arr": { margin: "0 0.3em", color: "var(--accent)" },
  ".cm-delim": { color: "var(--accent)" },
  ".cm-cloze": { padding: "1px 4px", borderRadius: "6px", backgroundColor: "color-mix(in srgb, var(--accent) 20%, transparent)" },
  ".cm-highlight": { backgroundColor: "color-mix(in srgb, var(--accent) 26%, transparent)", borderRadius: "3px" },
  ".cm-tag": { color: mute, cursor: "pointer" },
  ".cm-tag:hover": { color: "var(--ink)" },
  ".cm-wikilink, .cm-mdlink": { cursor: "pointer", textDecoration: "underline", textDecorationColor: "color-mix(in srgb, currentColor 35%, transparent)", textUnderlineOffset: "3px" },
  ".cm-wikilink:hover, .cm-mdlink:hover": { textDecorationColor: "currentColor" },
  ".cm-wikilink-src": { color: mute },
  ".cm-quote": { paddingLeft: "16px", boxShadow: "inset 2px 0 0 var(--line)", color: mute },
  ".cm-quote-title": { color: "var(--ink)", fontWeight: "600" },
  ".cm-rule": { height: "22px", lineHeight: "22px", background: "linear-gradient(var(--line), var(--line)) 0 50% / 100% 1px no-repeat" },
  // Beside the text, which it does not push into another line.
  ".cm-badge": { position: "absolute", marginLeft: "12px", padding: "0 6px", fontSize: "13px", lineHeight: "2", whiteSpace: "nowrap", textIndent: "0", color: mute, backgroundColor: "var(--panel)", borderRadius: "8px", userSelect: "none", pointerEvents: "none", display: "none" },
  ".cm-card .cm-badge": { backgroundColor: "var(--tint)" },
  ".cm-line:hover .cm-badge": { display: "inline" },
  ".cm-foldPlaceholder": { background: "transparent", border: "0", color: mute, padding: "0 6px" },

  ".cm-codeblock, .cm-frontmatter": { fontFamily: mono, fontSize: "13.5px", lineHeight: "1.6", padding: "0 14px", backgroundColor: "var(--soft)" },
  ".cm-frontmatter-first": { paddingTop: "10px", borderRadius: "10px 10px 0 0" },
  // The room below is a border without the colour of the block.
  ".cm-frontmatter-last": { paddingBottom: "10px", borderBottom: "16px solid transparent", backgroundClip: "padding-box", borderRadius: "0 0 10px 10px / 0 0 26px 26px" },
  ".cm-fence": { color: mute, fontSize: "12px", paddingTop: "6px", borderRadius: "10px 10px 0 0" },
  ".cm-fence-end": { padding: "0 14px 2px", borderRadius: "0 0 10px 10px", lineHeight: "12px" },
  ".cm-image": { display: "block", maxWidth: "100%", maxHeight: "460px", margin: "8px 0", border: "1px solid var(--line)", borderRadius: "10px" },
  ".cm-math-block": { padding: "4px 0", overflowX: "auto", overflowY: "hidden" },
  ".cm-line .cm-math-block": { display: "inline-block", width: "100%", verticalAlign: "top", textIndent: "0" },
  ".cm-table": { padding: "4px 0", overflowX: "auto" },
  ".cm-table table": { overflowWrap: "normal", wordBreak: "normal" },
  ".cm-embed-block": { display: "block", margin: "8px 0", padding: "12px 16px 14px", border: "1px solid var(--line)", borderRadius: "12px", textIndent: "0", whiteSpace: "normal" },
  ".cm-embed-title": { display: "inline-block", marginBottom: "4px", fontSize: "13px", color: mute },
  ".cm-zoom-crumb": { display: "block", width: "100%", margin: "0 0 14px", padding: "8px 0", fontSize: "14px", textAlign: "left", color: mute, cursor: "pointer" },
  ".cm-zoom-crumb:hover": { color: "var(--ink)" },

  ".cm-tooltip": float,
  ".cm-tooltip.cm-tooltip-hover": { boxShadow: "none", border: "0", background: "none" },
  ".cm-link-preview": { ...float, whiteSpace: "normal", width: "max-content", maxWidth: "min(380px, calc(100vw - 32px))", maxHeight: "300px", overflow: "auto", padding: "14px 16px", fontSize: "14px" },
  ".cm-link-preview h3": { fontSize: "17px", marginBottom: "6px" },
  ".cm-tooltip.cm-format": { display: "flex", gap: "2px", padding: "4px" },
  ".cm-format button": { minWidth: "32px", padding: "6px 10px", borderRadius: "8px", fontSize: "14px" },
  ".cm-format button:hover": { backgroundColor: "var(--press)" },
  ".cm-format [data-mark=markBold]": { fontWeight: "600" },
  ".cm-format [data-mark=markItalic]": { fontStyle: "italic" },

  ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: "inherit", minWidth: "240px", maxWidth: "min(440px, calc(100vw - 16px))", maxHeight: "310px", padding: "5px" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { display: "flex", alignItems: "center", gap: "16px", padding: "7px 10px", borderRadius: "8px", fontSize: "14px" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--press)", color: "var(--ink)" },
  ".cm-completionLabel": { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "600" },
  ".cm-completionDetail": { marginLeft: "auto", color: mute, fontStyle: "normal", fontSize: "12.5px", whiteSpace: "nowrap" },

  ".cm-panels": { zIndex: "20", backgroundColor: "var(--panel)", color: "var(--ink)" },
  ".cm-panels-top": { borderBottom: "0", top: "8px" },
  // Find, replace and what counts as found, each in a row of its own.
  ".cm-panel.cm-search": { ...float, display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px", margin: "0 0 14px", padding: "10px" },
  ".cm-panel.cm-search br": { display: "none" },
  ".cm-panel.cm-search::before, .cm-panel.cm-search::after": { content: '""', width: "100%", height: "0", marginTop: "-8px" },
  ".cm-panel.cm-search::before": { order: "2" },
  ".cm-panel.cm-search::after": { order: "4" },
  ".cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label": { margin: "0" },
  ".cm-panel.cm-search [name=replace], .cm-panel.cm-search [name=replaceAll]": { order: "3" },
  ".cm-textfield": { ...plain, flex: "1 1 200px", minWidth: "0", height: "36px", padding: "0 11px", border: "1px solid color-mix(in srgb, var(--ink) 48%, var(--panel))", borderRadius: "10px", fontSize: "14px", color: "var(--ink)", backgroundColor: "var(--panel)" },
  ".cm-textfield:focus": { outline: "2px solid var(--accent)", outlineOffset: "-1px", borderColor: "transparent" },
  ".cm-button": { ...plain, height: "36px", padding: "0 12px", borderRadius: "10px", fontSize: "14px", backgroundColor: "var(--soft)", color: "var(--ink)" },
  ".cm-button:hover": { backgroundColor: "color-mix(in srgb, var(--ink) 9%, var(--panel))" },
  ".cm-button:active": { backgroundImage: "none" },
  ".cm-panel.cm-search [name=close]": { position: "static", order: "1", width: "36px", height: "36px", borderRadius: "10px", fontSize: "20px", color: mute },
  ".cm-panel.cm-search label": { order: "5", display: "inline-flex", alignItems: "center", gap: "6px", marginRight: "10px", fontSize: "13px", color: mute },
  ".cm-panel.cm-search input[type=checkbox]": { accentColor: "var(--ink)", margin: "0" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--accent) 22%, transparent) !important", borderRadius: "3px" },
  ".cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--accent) 48%, transparent) !important" },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in srgb, var(--ink) 8%, transparent)" },

  "@media (max-width: 820px), (pointer: coarse)": {
    ".cm-bullet::after": { content: '""', position: "absolute", inset: "-4px -2px -4px -12px" },
    ".cm-task": { width: "20px", height: "20px", marginTop: "3px" },
    ".cm-format button": { minHeight: "44px" },
    ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { minHeight: "44px" },
    ".cm-panel.cm-search [name=search]": { order: "-2", flexBasis: "calc(100% - 52px)" },
    ".cm-panel.cm-search [name=close]": { order: "-1", width: "44px", height: "44px" },
    // There is room for the text and the keyboard only without what is rare.
    ".cm-panel.cm-search label, .cm-panel.cm-search [name^=replace], .cm-panel.cm-search [name=select], .cm-panel.cm-search::after": { display: "none" },
    ".cm-textfield": { fontSize: "16px", height: "44px" },
    ".cm-button": { height: "44px" },
  },
})
