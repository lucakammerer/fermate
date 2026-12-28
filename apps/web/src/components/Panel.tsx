import type { ReactNode, Ref } from "react"
import { useEffect, useRef, useState } from "react"
import { keep } from "../lib/keep"

/** The column with what belongs to a note or a PDF. It is open or closed for all of them. */
export function usePanel() {
  const [open, setOpen] = useState(() => localStorage.getItem("fermate.panel") === "1")
  const ref = useRef<HTMLElement>(null)
  useEffect(() => keep("fermate.panel", open ? "1" : ""), [open])
  const toggle = () => {
    setOpen(!open)
    // Where there is no room it comes below the text, which can be far away.
    requestAnimationFrame(() => {
      const el = ref.current
      if (open || !el || el.offsetLeft > 0) return
      el.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })
    })
  }
  return [ref, open, toggle] as const
}

export function Panel({ ref, open, label, children }: { ref: Ref<HTMLElement>; open: boolean; label: string; children: ReactNode }) {
  return (
    <aside ref={ref} className={open ? "panel on" : "panel"} inert={!open} aria-label={label}>
      <div className="panel-in">{children}</div>
    </aside>
  )
}
