import type { ReactNode } from "react"

/** For a view that has nothing to show: one sentence and the button for the next step. */
export function Empty({ title, text, children }: { title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h1>{title}</h1>
      {text && <p>{text}</p>}
      {children}
    </div>
  )
}
