import type { CourseStats, DayCount } from "@gyrus/core"
import { useI18n } from "../lib/i18n"

const MIN_PAST = 45
const MAX_PAST = 150

export function Skyline({ heatmap, forecast, reviewsToday, courses }: { heatmap: DayCount[]; forecast: DayCount[]; reviewsToday: number; courses: CourseStats[] }) {
  const { t, locale } = useI18n()
  const history = heatmap.slice(0, -1)
  const first = history.findIndex((d) => d.count > 0)
  const span = first < 0 ? MIN_PAST : Math.min(MAX_PAST, Math.max(MIN_PAST, history.length - first + 10))
  const past = history.slice(-span)
  const exams = courses.filter((c) => c.exam && c.daysLeft !== undefined && c.daysLeft >= 0).sort((a, b) => b.daysLeft! - a.daysLeft!)
  const future = Math.max(forecast.length, ...exams.map((c) => c.daysLeft! + 4))
  const days = past.length + future
  const todayIdx = past.length
  const value = (i: number) => (i < todayIdx ? past[i].count : i === todayIdx ? reviewsToday + (forecast[0]?.count ?? 0) : (forecast[i - todayIdx]?.count ?? 0))
  const max = Math.max(4, ...Array.from({ length: days }, (_, i) => value(i)))
  const H = 200
  const STEP = 6
  const W = days * STEP
  const fmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" })
  const month = new Intl.DateTimeFormat(locale, { month: "short" })
  const dateAt = (i: number) => {
    const d = new Date()
    d.setDate(d.getDate() + i - todayIdx)
    return d
  }
  const pct = (i: number) => `${((i * STEP + STEP / 2) / W) * 100}%`
  const total = history.reduce((s, d) => s + d.count, 0) + reviewsToday

  return (
    <figure className="relative">
      <div className="relative h-[86px]" aria-hidden>
        {exams.map((c, n) => {
          const i = todayIdx + c.daysLeft!
          return (
            <div key={c.id} className="absolute bottom-0 flex flex-col items-end" style={{ right: `calc(100% - ${pct(i)})`, top: `${n * 26}px` }}>
              <span className="whitespace-nowrap pr-0 text-[13px] leading-none">
                <span className="font-[650] [font-stretch:108%]">{c.title}</span> <span className="text-muted">{fmt.format(dateAt(i))}</span>
              </span>
              <span className="mt-1.5 w-px flex-1 translate-x-[0.5px] bg-muted" />
            </div>
          )
        })}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-[200px] w-full" role="img" aria-label={t("skylineCaption", { n: total, due: forecast[0]?.count ?? 0 })}>
        {Array.from({ length: days }, (_, i) => {
          const v = value(i)
          const h = v ? Math.max(3, (v / max) * (H - 4)) : 0
          const x = i * STEP
          if (i < todayIdx) return h ? <rect key={i} x={x} y={H - h} width={STEP - 2} height={h} className="fill-line" /> : null
          if (i === todayIdx) return <rect key={i} x={x} y={H - Math.max(h, 3)} width={STEP - 2} height={Math.max(h, 3)} className="fill-signal" />
          return h ? <rect key={i} x={x + 0.5} y={H - h + 0.5} width={STEP - 3} height={h - 1} fill="none" className="stroke-muted" strokeWidth={1} vectorEffect="non-scaling-stroke" /> : null
        })}
        {exams.map((c) => (
          <rect key={c.id} x={(todayIdx + c.daysLeft!) * STEP + STEP / 2 - 0.5} y={0} width={1} height={H} className="fill-muted" />
        ))}
        <rect x={0} y={H - 1} width={W} height={1} className="fill-[var(--g-line)]" />
      </svg>
      <div className="relative mt-2 h-4 text-[12px] tabular-nums text-muted" aria-hidden>
        {Array.from({ length: days }, (_, i) => i)
          .filter((i) => dateAt(i).getDate() === 1)
          .map((i) => (
            <span key={i} className="absolute -translate-x-1/2" style={{ left: pct(i) }}>
              {month.format(dateAt(i))}
            </span>
          ))}
        <span className="absolute -translate-x-1/2 text-signal" style={{ left: pct(todayIdx) }}>
          {t("today")}
        </span>
      </div>
      <figcaption className="mt-5 text-right text-[13px] leading-snug text-muted">
        <span className="block">{t("skylineHow")}</span>
        <span className="block">{t("skylineCaption", { n: total, due: forecast[0]?.count ?? 0 })}</span>
      </figcaption>
    </figure>
  )
}
