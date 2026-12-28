import { Fragment } from "react"
import { useI18n } from "../lib/i18n"
import { Modal } from "./Dialog"

const keys: [keys: string, en: string, de: string][] = [
  ["⌘K", "Search, commands, note to Inbox", "Suchen, Befehle, Notiz in die Inbox"],
  ["⌘.", "Hide the sidebar", "Seitenleiste ausblenden"],
  ["⇧ click", "Open a link beside the note", "Link neben der Notiz öffnen"],
  ["Space  1 to 4  U  E", "Show answer, grade, undo, edit the card", "Antwort zeigen, bewerten, rückgängig, Karte bearbeiten"],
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
const german: Record<string, string> = { click: "Klick", "in a line": "in einer Zeile", "in a PDF": "in einem PDF", Enter: "Eingabe", Space: "Leertaste", to: "bis" }

export function KeyList() {
  const { lang } = useI18n()
  const words = (s: string) => (lang === "de" ? s.replace(/click|in a line|in a PDF|Enter|Space|\bto\b/g, (w) => german[w]) : s)
  return (
    <dl className="keys">
      {keys.map(([k, en, de]) => (
        <Fragment key={k}>
          <dt>{words(k)}</dt>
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
