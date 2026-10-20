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
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] border-collapse text-left tabular-nums">
            <thead>
              <tr className="border-b border-line text-[13px] text-muted">
                <th className="py-2 pr-4 font-normal" />
                <th className="py-2 pr-4 font-normal">{t("exam")}</th>
                <th className="py-2 pr-4 text-right font-normal">
                  {t("new")}, {t("remaining")}
                </th>
                <th className="py-2 text-right font-normal">{t("newPerDay")}</th>
              </tr>
            </thead>
            <tbody>
              {plan.courses.map((c) => (
                <tr key={c.id} className="border-b border-line">
                  <td className="py-2.5 pr-4 font-[650] [font-stretch:108%]">{c.title}</td>
                  <td className="py-2.5 pr-4 text-[15px]">
                    {c.exam ? dateFmt.format(new Date(`${c.exam}T12:00:00`)) : t("noExam")}
                    <span className="ml-2 text-muted">{c.exam ? examLabel(t, c.daysLeft) : ""}</span>
                  </td>
                  <td className="py-2.5 pr-4 text-right">{c.newRemaining}</td>
                  <td className="py-2.5 text-right">{c.newPerDay}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
