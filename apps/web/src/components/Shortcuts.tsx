import { Fragment } from "react"
import { type Lang, useI18n } from "../lib/i18n"
import { Modal } from "./Dialog"

const keys: [keys: string, en: string, de: string][] = [
  ["⌘K  ⌘Enter", "Search and commands, open what was found in a new tab", "Suchen und Befehle, Treffer in neuem Tab öffnen"],
  ["⌘.", "Hide the sidebar", "Seitenleiste ausblenden"],
  ["⇧ click", "Open a link beside the note", "Link neben der Notiz öffnen"],
  ["Space  1 to 4", "Show the answer, grade it", "Antwort zeigen, bewerten"],
  ["⌘Z  U  E", "While studying: take back the grade, edit the card", "Beim Lernen: Bewertung zurücknehmen, Karte bearbeiten"],
  ["↑ ↓  in a PDF", "Mark a line, with ⇧ more of them, ← → by word, Enter keeps it", "Zeile markieren, mit ⇧ mehrere, ← → wortweise, Eingabe behält sie"],
  ["Esc  Tab", "Leave the text of a note", "Den Text einer Notiz verlassen"],
  ["/", "Insert something in a note", "In einer Notiz etwas einfügen"],
  ["[[  ((", "Link a note, refer to a line", "Notiz verlinken, auf eine Zeile verweisen"],
  ["⌘B  ⌘I  ⌘E", "Bold, italic, code", "Fett, kursiv, Code"],
  ["⌘⇧H  ⌘⇧C", "Highlight, cloze", "Markieren, Lückentext"],
  ["Tab  ⇧Tab", "Indent, outdent", "Einrücken, ausrücken"],
  ["⌥↑  ⌥↓", "Move a line", "Zeile verschieben"],
  ["⌘.  Esc  in a line", "Show only this line and what is below it, back", "Nur diese Zeile und was darunter liegt zeigen, zurück"],
  ["⌘F", "Find in the note", "In der Notiz suchen"],
  ["⌘S", "Save now", "Sofort speichern"],
  ["?", "This list", "Diese Liste"],
]
const german: Record<string, string> = { click: "Klick", "in a line": "in einer Zeile", "in a PDF": "in einem PDF", Enter: "Eingabe", Space: "Leertaste", to: "bis", Ctrl: "Strg", Shift: "Umschalt" }
const isMac = /Mac|iP/.test(navigator.platform)

/** The name of a key in the language of the app, and as it stands on the keyboard. */
export function keyWords(keys: string, lang: Lang): string {
  const own = isMac ? keys : keys.replace(/⌘ ?/g, "Ctrl ").replaceAll("⌥", "Alt ").replaceAll("⇧", "Shift ")
  return lang === "de" ? own.replace(/click|in a line|in a PDF|Enter|Space|\bto\b|Ctrl|Shift/g, (w) => german[w]) : own
}

function KeyList() {
  const { lang } = useI18n()
  return (
    <dl className="keys">
      {keys.map(([k, en, de]) => (
        <Fragment key={k}>
          <dt>{keyWords(k, lang)}</dt>
          <dd>{lang === "de" ? de : en}</dd>
        </Fragment>
      ))}
    </dl>
  )
}

export function Shortcuts({ onClose }: { onClose: () => void }) {
  const { t } = useI18n()
  return (
    <Modal className="dialog big" label={t("shortcuts")} onClose={onClose}>
      <h2>{t("shortcuts")}</h2>
      <KeyList />
      <div className="acts">
        <button className="btn" onClick={onClose}>
          {t("close")}
        </button>
      </div>
    </Modal>
  )
}
