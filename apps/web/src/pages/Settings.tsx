import { KeyList } from "../components/Shortcuts"
import { type Lang, useI18n } from "../lib/i18n"
import { usePhone } from "../lib/media"
import { type Theme, setTheme, useTheme } from "../lib/theme"

function Pick<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: [T, string][]; onPick: (v: T) => void }) {
  return (
    <div className="row">
      <b className="b">{label}</b>
      <div className="pick" role="group" aria-label={label}>
        {options.map(([v, name]) => (
          <button key={v} aria-pressed={v === value} onClick={() => onPick(v)}>
            {name}
          </button>
        ))}
      </div>
    </div>
  )
}

export function Settings() {
  const { t, lang, setLang } = useI18n()
  const theme = useTheme()
  const phone = usePhone()
  return (
    <div className="in narrow">
      <div className="head">
        <h1>{t("settings")}</h1>
      </div>
      <Pick<Theme> label={t("appearance")} value={theme} onPick={setTheme} options={[["light", t("light")], ["dark", t("dark")], ["system", t("system")]]} />
      <Pick<Lang> label={t("languageLabel")} value={lang} onPick={setLang} options={[["de", "Deutsch"], ["en", "English"]]} />
      {!phone && (
        <section className="sec">
          <h2>{t("shortcuts")}</h2>
          <KeyList />
        </section>
      )}
    </div>
  )
}
