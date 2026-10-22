import type { ReactNode } from "react"

export function Section({ title, children, hint }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="grid gap-x-10 gap-y-5 border-t border-line pb-20 pt-6 md:grid-cols-[11rem_1fr]">
      <div>
        <h2 className="label">{title}</h2>
        {hint && <p className="mt-1.5 text-[13px] leading-snug text-muted max-md:hidden">{hint}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  )
}

export function Page({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-6xl px-5 pb-24 pt-14 sm:px-10">
      <div className="mb-16 flex flex-wrap items-end justify-between gap-4">
        <h1 className="display text-[clamp(3rem,7vw,5.5rem)]">{title}</h1>
        {aside}
      </div>
      {children}
    </div>
  )
}
