import type { ReactNode } from "react"

export function Section({ title, children, hint }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="sec">
      <h2>{title}</h2>
      {hint && <p className="m fine">{hint}</p>}
      {children}
    </section>
  )
}

export function Page({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="in">
      <div className="head">
        <h1>{title}</h1>
        {aside}
      </div>
      {children}
    </div>
  )
}
