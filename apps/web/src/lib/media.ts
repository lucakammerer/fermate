import { useSyncExternalStore } from "react"

/** As wide as the phone layout of design.css. */
const phone = matchMedia("(max-width: 820px)")

export const usePhone = (): boolean => useSyncExternalStore((s) => (phone.addEventListener("change", s), () => phone.removeEventListener("change", s)), () => phone.matches)
