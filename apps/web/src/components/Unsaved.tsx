import { Link } from "wouter"
import { useI18n } from "../lib/i18n"
import { drafts, useDrafts } from "../lib/unsaved"
import { notePath } from "../lib/vault"

/** Unsaved text of notes that are not open, which would be forgotten otherwise. */
export function Unsaved() {
  const { t } = useI18n()
  useDrafts()
  const waiting = drafts.waiting()
  if (!waiting.length) return null
  return (
    <p className="sticky bottom-0 z-10 flex flex-wrap gap-x-5 border-t border-line bg-bg px-5 py-3 text-[14px] sm:px-10" role="alert">
      <span className="text-signal">{t("notSavedIn")}</span>
      {waiting.map((d) => (
        <Link key={d.key} href={notePath(d.path)} className="link">
          {d.path.replace(/\.md$/i, "")}
        </Link>
      ))}
    </p>
  )
}
