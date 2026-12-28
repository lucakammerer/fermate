import { Link } from "wouter"
import { byExam, examLine } from "../lib/exam"
import { useI18n } from "../lib/i18n"
import { coursePath, useVault } from "../lib/vault"

/** All courses, the next exam first. */
export function CourseTiles() {
  const { t } = useI18n()
  const { stats, courses } = useVault()
  return (
    <div className="tiles">
      {[...courses].sort(byExam).map((c) => {
        const own = stats?.courses.find((s) => s.id === c.id)
        return (
          <Link key={c.path} href={coursePath(c.id)} className="tile">
            <b className="cut">{c.title}</b>
            <span className="m">{[examLine(t, own?.daysLeft), own?.queue ? t("cardsDue", { n: own.queue }) : t("nothingDue")].join(", ")}</span>
          </Link>
        )
      })}
    </div>
  )
}
