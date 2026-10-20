import { useI18n } from "../lib/i18n"

const keys: [string, string, string][] = [
  ["⌘K", "Search, commands, quick capture", "Suche, Befehle, Schnellnotiz"],
  ["?", "This list", "Diese Liste"],
  ["/", "Insert menu in the editor", "Einfügemenü im Editor"],
  ["[[  ((", "Link a note, reference a block", "Notiz verlinken, Block referenzieren"],
  ["⌘B ⌘I ⌘E", "Bold, italic, code", "Fett, kursiv, Code"],
  ["⌘⇧H ⌘⇧C", "Highlight, cloze", "Markieren, Lückentext"],
  ["Tab ⇧Tab", "Indent, outdent with children", "Ein- und ausrücken mit Kindern"],
  ["⌥↑ ⌥↓", "Move block", "Block verschieben"],
  ["⌘.  Esc", "Zoom into block, zoom out", "In Block zoomen, zurück"],
  ["⌥ click bullet", "Zoom into block", "In Block zoomen"],
  ["drag bullet", "Move block", "Block verschieben"],
  ["⇧ click link", "Open in side pane", "Im Seitenbereich öffnen"],
  ["⌘S", "Save now", "Sofort speichern"],
  ["Space  1-4  U  E", "Reveal, grade, undo, edit in review", "Zeigen, bewerten, rückgängig, bearbeiten"],
]

export function Shortcuts({ onClose }: { onClose: () => void }) {
  const { t, lang } = useI18n()
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-ink/40 px-3 pt-[10vh]" onMouseDown={onClose}>
      <div className="w-full max-w-lg border border-line bg-bg p-6" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label={t("shortcuts")}>
        <h2 className="heading mb-4 text-[22px]">{t("shortcuts")}</h2>
        <dl className="grid grid-cols-[9rem_1fr] gap-x-6 gap-y-2 border-t border-line pt-4 text-[14px]">
          {keys.map(([k, en, de]) => (
            <div key={k} className="contents">
              <dt className="font-[650] tabular-nums">{k}</dt>
              <dd className="text-muted">{lang === "de" ? de : en}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  )
}
