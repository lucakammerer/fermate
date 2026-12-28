import { useSyncExternalStore } from "react"
import { keep } from "./keep"

export type Theme = "light" | "dark" | "system"

const KEY = "fermate.theme"
const system = matchMedia("(prefers-color-scheme: dark)")
const subs = new Set<() => void>()
const root = document.documentElement

const chosen = (): Theme => {
  const own = localStorage.getItem(KEY)
  return own === "light" || own === "dark" ? own : "system"
}
/** What is on the screen now. */
export const shown = (): "light" | "dark" => (root.dataset.theme === "dark" ? "dark" : "light")

export function applyTheme() {
  const own = chosen()
  root.dataset.theme = own === "system" ? (system.matches ? "dark" : "light") : own
  const { backgroundColor } = getComputedStyle(document.body)
  document.querySelectorAll('meta[name="theme-color"]').forEach((bar) => bar.setAttribute("content", backgroundColor))
  for (const s of subs) s()
}
system.addEventListener("change", applyTheme)

export function setTheme(theme: Theme) {
  if (theme === "system") localStorage.removeItem(KEY)
  else keep(KEY, theme)
  // One picture fades into the other.
  if (document.startViewTransition) document.startViewTransition(applyTheme)
  else applyTheme()
}

export const useTheme = (): Theme => useSyncExternalStore((s) => (subs.add(s), () => void subs.delete(s)), chosen)
