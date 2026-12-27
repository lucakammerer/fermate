import { Link } from "wouter"
import { useI18n } from "../lib/i18n"
import { drafts, useDrafts } from "../lib/unsaved"
import { nameOf, notePath, titleOf, useVault } from "../lib/vault"

/** Unsaved text of notes that are not open, which would be forgotten otherwise. */
export function Unsaved() {
  const { t } = useI18n()
  const { files } = useVault()
  useDrafts()
  const waiting = drafts.waiting()
  if (!waiting.length) return null
  return (
    <p className="warn stay" role="alert">
      <span>
        {t("notSavedIn")}:{" "}
        {waiting.map((d) => (
          <Link key={d.key} href={notePath(d.path)} title={d.path} className="link b">
            {titleOf(files, d.path) || nameOf(d.path)}
          </Link>
        ))}
      </span>
    </p>
  )
}
