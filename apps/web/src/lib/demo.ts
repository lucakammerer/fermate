import { useSyncExternalStore } from "react"
import { nav } from "./nav"

/** On the website, where each visitor has a copy of the notes for an hour. */
export const isDemo = globalThis.document?.documentElement.hasAttribute("data-demo") ?? false
/** The window on the website shows the app too. */
export const isFramed = globalThis.window !== globalThis.window?.top

// The window on the website goes on where the app was left.
if (isDemo && !isFramed) window.addEventListener("pagehide", () => sessionStorage.setItem("fermate.left", nav.state.href))

type End = "demo_over" | "demo_full"
let end: End | undefined
const subs = new Set<() => void>()

/** The copy of the visitor is gone, or there is no room for one. */
export function demoIsOver(why: End): void {
  end = why
  for (const s of subs) s()
}
export const useDemoEnd = (): End | undefined => useSyncExternalStore((s) => (subs.add(s), () => void subs.delete(s)), () => end)

/** Back to the website as it was left. */
export function endDemo(): void {
  if (document.referrer === `${location.origin}/`) history.go(-nav.state.at - 1)
  else location.href = "/"
}
