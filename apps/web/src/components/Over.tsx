import type { ReactNode } from "react"

/** The small line above the title: where the page belongs on the left, what it can do on the right. */
export function Over({ place, children }: { place: ReactNode; children?: ReactNode }) {
  return (
    <div className="over">
      <span className="m cut">{place}</span>
      {children}
    </div>
  )
}
