import { X } from "lucide-react"
import type { ReactNode } from "react"
import { openHelp } from "../lib/dialog"
import { type Lang, useI18n } from "../lib/i18n"
import { type Theme, setTheme, useTheme } from "../lib/theme"
import { Modal } from "./Dialog"
import { Pick } from "./Pick"
import { keyWords } from "./Shortcuts"

const Row = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="row">
    <span>{name}</span>
    {children}
  </div>
)

export function Settings({ onClose }: { onClose: () => void }) {
  const { t, lang, setLang } = useI18n()
  const theme = useTheme()
  const keys = [
    [t("search"), "⌘ K"],
    [t("keySidebar"), "⌘ ."],
    [t("showAnswer"), "Space"],
    [t("keyGrade"), "1 to 4"],
    [t("keyUndo"), "⌘ Z"],
  ]
  return (
    <Modal label={t("settings")} onClose={onClose}>
      <div className="split">
        <h2>{t("settings")}</h2>
        <button className="btn bare" aria-label={t("close")} onClick={onClose}>
          <X className="icon" />
        </button>
      </div>
      <Row name={t("appearance")}>
        <Pick<Theme> label={t("appearance")} value={theme} onPick={setTheme} options={[["light", t("light")], ["dark", t("dark")], ["system", t("system")]]} />
      </Row>
      <Row name={t("languageLabel")}>
        <Pick<Lang> label={t("languageLabel")} value={lang} onPick={setLang} options={[["de", "Deutsch"], ["en", "English"]]} />
      </Row>
      <div className="desk">
        <h3 className="m fine">{t("shortcuts")}</h3>
        {keys.map(([name, key]) => (
          <Row key={name} name={name}>
            <kbd>{keyWords(key, lang)}</kbd>
          </Row>
        ))}
        <button className="btn alt" onClick={() => (onClose(), openHelp())}>
          {t("allShortcuts")}
        </button>
      </div>
    </Modal>
  )
}
