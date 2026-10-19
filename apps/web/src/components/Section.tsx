import type { ReactNode } from "react"

export function Section({ title, children, hint }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="grid gap-x-10 gap-y-4 border-t border-line pb-12 pt-4 md:grid-cols-[11rem_1fr]">
      <div>
        <h2 className="label">{title}</h2>
        {hint && <p className="mt-1 text-[13px] leading-snug text-muted max-md:hidden">{hint}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  )
}

export function Page({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-6xl px-5 pb-16 pt-10 sm:px-10">
      <div className="mb-10 flex flex-wrap items-end justify-between gap-4">
        <h1 className="display text-[clamp(2.6rem,6vw,4.5rem)]">{title}</h1>
        {aside}
      </div>
      {children}
    </div>
  )
}

export function Meter({ value, label }: { value: number | null; label?: string }) {
  const pct = value === null ? 0 : Math.round(value * 100)
  return (
    <div className="flex items-center gap-3" title={label}>
      <div className="relative h-[6px] flex-1 bg-wash">
        <div className="absolute inset-y-0 left-0 bg-signal" style={{ width: `${pct}%` }} />
      </div>
      <span className="w-10 text-right text-[14px] tabular-nums">{value === null ? "–" : `${pct}%`}</span>
    </div>
  )
}
