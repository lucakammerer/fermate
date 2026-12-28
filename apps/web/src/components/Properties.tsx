import { DEFAULT_NEW_PER_DAY } from "@fermate/core"
import { type FormEvent, type InputHTMLAttributes, useState } from "react"
import { useI18n } from "../lib/i18n"
import { propertiesOf, withProperties } from "../lib/properties"
import { Modal } from "./Dialog"

const listOf = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : typeof value === "string" ? value.split(",").map((x) => x.trim()) : []).filter(Boolean)
const words = (typed: string) => typed.split(",").map((x) => x.trim().replace(/^#/, "")).filter(Boolean)

function Field({ label, hint, value, onChange, ...input }: { label: string; hint: string; value: string; onChange: (value: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, "onChange">) {
  return (
    <label className="field">
      <span>{label}</span>
      <input className="input" value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" {...input} />
      <small className="m">{hint}</small>
    </label>
  )
}

/** What a note says about itself above its text. The exam of a course has a page of its own. */
export function Properties({ text, course, onSave, onText, onClose }: { text: string; course: boolean; onSave: (text: string) => void; onText: () => void; onClose: () => void }) {
  const { t } = useI18n()
  const [old] = useState(() => {
    const p = propertiesOf(text)
    return { names: listOf(p.aliases ?? p.alias).join(", "), tags: listOf(p.tags).join(", "), fresh: typeof p.new_per_day === "number" ? String(p.new_per_day) : "" }
  })
  const [names, setNames] = useState(old.names)
  const [tags, setTags] = useState(old.tags)
  const [fresh, setFresh] = useState(old.fresh)
  const [stuck, setStuck] = useState(false)
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    // A value that nobody touched keeps the form that its author gave it.
    const values = {
      ...(names !== old.names && { aliases: words(names), alias: undefined }),
      ...(tags !== old.tags && { tags: words(tags) }),
      ...(fresh !== old.fresh && { new_per_day: fresh ? Number(fresh) : undefined }),
    }
    if (Object.keys(values).length) {
      const changed = withProperties(text, values)
      if (changed === null) return setStuck(true)
      onSave(changed)
    }
    onClose()
  }
  return (
    <Modal label={t("properties")} onClose={onClose}>
      <form onSubmit={onSubmit}>
        <h2>{t("properties")}</h2>
        <Field label={t("otherNames")} hint={t("otherNamesText")} value={names} onChange={setNames} />
        <Field label={t("tags")} hint={t("tagsText")} value={tags} onChange={setTags} />
        {course && <Field label={t("newADay")} hint={t("newADayText", { n: DEFAULT_NEW_PER_DAY })} type="number" min={0} max={999} value={fresh} onChange={setFresh} />}
        {stuck && (
          <p className="warn" role="alert">
            {t("propertiesStuck")}
          </p>
        )}
        <div className="acts">
          <button type="button" className="btn bare" onClick={() => (onClose(), onText())}>
            {t("asText")}
          </button>
          <button type="button" className="btn alt" onClick={onClose}>
            {t("cancel")}
          </button>
          <button className="btn">{t("save")}</button>
        </div>
      </form>
    </Modal>
  )
}
