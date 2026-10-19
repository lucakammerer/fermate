import { useSyncExternalStore } from "react"

export type Theme = "light" | "dark"

const subs = new Set<() => void>()
const current = (): Theme => (document.documentElement.classList.contains("dark") ? "dark" : "light")

function set(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark")
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#1d2326" : "#e4e7e5")
  localStorage.setItem("gyrus.theme", theme)
  for (const s of subs) s()
}

export function useTheme(): [Theme, () => void] {
  const theme = useSyncExternalStore((s) => (subs.add(s), () => void subs.delete(s)), current)
  return [theme, () => set(theme === "dark" ? "light" : "dark")]
}
