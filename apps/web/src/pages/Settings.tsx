import { Bar } from "../components/Bar"
import { Pick } from "../components/Pick"
import { KeyList } from "../components/Shortcuts"
import { type Lang, useI18n } from "../lib/i18n"
import { usePhone } from "../lib/media"
import { type Theme, setTheme, useTheme } from "../lib/theme"

const Choice: typeof Pick = (props) => (
  <div className="row">
    <span className="b">{props.label}</span>
    <Pick {...props} />
  </div>
)

export function Settings() {
  const { t, lang, setLang } = useI18n()
  const theme = useTheme()
  const phone = usePhone()
  return (
    <div className="in">
      <Bar title={t("settings")} />
      <div className="head">
        <h1>{t("settings")}</h1>
      </div>
      <Choice<Theme> label={t("appearance")} value={theme} onPick={setTheme} options={[["light", t("light")], ["dark", t("dark")], ["system", t("system")]]} />
      <Choice<Lang> label={t("languageLabel")} value={lang} onPick={setLang} options={[["de", "Deutsch"], ["en", "English"]]} />
      {!phone && (
        <section className="sec">
          <h2>{t("shortcuts")}</h2>
          <KeyList />
        </section>
      )}
    </div>
  )
}
