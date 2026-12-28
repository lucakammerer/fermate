import { useLayoutEffect, useRef } from "react"
import { play, slides } from "../lib/motion"

const left = new Map<string, { rect: DOMRect; at: number }>()

/** The mark behind the one thing of a group that is chosen. When another one is, it slides there. */
export function Thumb({ group }: { group: string }) {
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    const from = left.get(group)
    if (from && performance.now() - from.at < 100) slides(el, from.rect)
    else if (from) play(el, { opacity: 0 }, { opacity: 1 }, 200, "ease-out")
    return () => void left.set(group, { rect: el.getBoundingClientRect(), at: performance.now() })
  }, [group])
  return <i ref={ref} className="thumb" />
}
