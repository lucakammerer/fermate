import type { PlanCourse, PlanDay } from "@gyrus/core"
import { useEffect, useState } from "react"
import { Page, Section } from "../components/Section"
import { api } from "../lib/api"
import { useVaultEvents } from "../lib/events"
import { useI18n } from "../lib/i18n"
import { examLabel } from "./Dashboard"

export function Plan() {
  const { t, locale } = useI18n()
  const [plan, setPlan] = useState<{ courses: PlanCourse[]; days: PlanDay[] } | null>(null)
  const load = () => void api.plan().then(setPlan, () => {})
  useEffect(load, [])
  useVaultEvents(load)
  const dayFmt = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" })
  const dateFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" })
  if (!plan) return null
  const max = Math.max(1, ...plan.days.map((d) => d.items.reduce((s, i) => s + i.reviews + i.new, 0)))
  const examDays = new Map(plan.courses.filter((c) => c.exam).map((c) => [c.exam!, c.title]))

  return (
    <Page title={t("plan")} aside={<p className="pb-2 text-[15px] text-muted">{t("planHint")}</p>}>
      <Section title={t("courses")}>
        <ul className="max-w-[62ch] space-y-5">
          {plan.courses.map((c) => (
            <li key={c.id}>
              <h3 className="heading text-[22px]">{c.title}</h3>
              <p className="mt-1">
                {c.exam ? `${t("exam")} ${dateFmt.format(new Date(`${c.exam}T12:00:00`))}, ${examLabel(t, c.daysLeft)}. ` : `${t("noExam")}. `}
                {t("planCourseLine", { left: c.newRemaining, perDay: c.newPerDay })}
              </p>
            </li>
          ))}
        </ul>
      </Section>
      <Section title={t("planner")}>
        <ol className="border-t border-line">
          {plan.days.map((d, i) => {
            const total = d.items.reduce((s, x) => s + x.reviews + x.new, 0)
            const exam = examDays.get(d.day)
            return (
              <li key={d.day} className="grid grid-cols-[6.5rem_1fr_3rem] items-center gap-x-4 border-b border-line py-2.5 sm:grid-cols-[8rem_1fr_19rem_3rem]">
                <span className={`text-[15px] ${i === 0 ? "font-[650] text-fg" : "text-muted"}`}>{dayFmt.format(new Date(`${d.day}T12:00:00`))}</span>
                <span className="relative h-[6px] bg-wash">
                  <span className={`absolute inset-y-0 left-0 ${i === 0 ? "bg-signal" : "bar-fill"}`} style={{ width: `${(total / max) * 100}%` }} />
                </span>
                <span className="text-[13px] text-muted max-sm:col-span-3 max-sm:row-start-2">
                  {exam ? (
                    <span className="text-signal">
                      {t("exam")} {exam}
                    </span>
                  ) : (
                    d.items.map((x) => (
                      <span key={x.course} className="mr-3 inline-block">
                        {x.title} <span className="text-fg">{x.reviews}</span>
                        {x.new > 0 && <span className="text-fg"> +{x.new}</span>}
                      </span>
                    ))
                  )}
                </span>
                <span className={`text-right tabular-nums ${total ? "" : "text-muted"}`}>{total || "–"}</span>
              </li>
            )
          })}
        </ol>
      </Section>
    </Page>
  )
}
