import { useSyncExternalStore } from "react"
import { api } from "./api"
import { isDemo } from "./demo"
import { Drafts } from "./drafts"
import { onVaultEvent } from "./events"
import { Pages } from "./pages"

// The next visit to the demo gets another copy of the notes.
export const drafts = new Drafts(api, isDemo ? sessionStorage : localStorage, new Pages(new BroadcastChannel("fermate.pages")))
drafts.restore()
onVaultEvent((e) => drafts.event(e))
window.addEventListener("online", () => void drafts.saveAll())

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") drafts.keep()
})
window.addEventListener("pagehide", () => drafts.keep())
window.addEventListener("beforeunload", (e) => {
  if (!drafts.keep()) e.preventDefault()
})

export const useDrafts = () => useSyncExternalStore(drafts.subscribe, () => drafts.version)
