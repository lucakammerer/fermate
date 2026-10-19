import type { DayCount } from "@gyrus/core"
import { useI18n } from "../lib/i18n"

export function Heatmap({ days }: { days: DayCount[] }) {
  const { locale } = useI18n()
  const max = Math.max(1, ...days.map((d) => d.count))
  const first = new Date(`${days[0]?.day}T12:00:00`)
  const offset = (first.getDay() + 6) % 7
  const cells = [...Array(offset).fill(null), ...days] as (DayCount | null)[]
  const weeks = Math.ceil(cells.length / 7)
  const level = (c: number) => (c === 0 ? 0 : Math.min(4, Math.ceil((c / max) * 4)))
  const fmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" })
  const S = 11
  return (
    <svg viewBox={`0 0 ${weeks * S} ${7 * S}`} className="block w-full max-w-[44rem]" role="img" aria-label="Review heatmap">
      {cells.map((d, i) =>
        d ? (
          <rect key={d.day} x={Math.floor(i / 7) * S} y={(i % 7) * S} width={S - 2} height={S - 2} className={`heat-${level(d.count)}`}>
            <title>{`${fmt.format(new Date(`${d.day}T12:00:00`))}: ${d.count}`}</title>
          </rect>
        ) : null,
      )}
    </svg>
  )
}

export function Bars({ days, highlightFirst = true }: { days: DayCount[]; highlightFirst?: boolean }) {
  const { locale } = useI18n()
  const max = Math.max(1, ...days.map((d) => d.count))
  const H = 64
  const STEP = 10
  const fmt = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" })
  return (
    <figure>
      <svg viewBox={`0 0 ${days.length * STEP} ${H}`} preserveAspectRatio="none" className="block h-16 w-full max-w-[44rem]" role="img" aria-label="Forecast">
        {days.map((d, i) => {
          const h = d.count ? Math.max(2, (d.count / max) * H) : 0
          return (
            <rect key={d.day} x={i * STEP} y={H - h} width={STEP - 3} height={h} className={i === 0 && highlightFirst ? "fill-signal" : "bar"}>
              <title>{`${fmt.format(new Date(`${d.day}T12:00:00`))}: ${d.count}`}</title>
            </rect>
          )
        })}
      </svg>
      <figcaption className="mt-1.5 flex max-w-[44rem] justify-between text-[12px] tabular-nums text-muted">
        <span>{fmt.format(new Date(`${days[0]?.day}T12:00:00`))}</span>
        <span>{fmt.format(new Date(`${days[days.length - 1]?.day}T12:00:00`))}</span>
      </figcaption>
    </figure>
  )
}
