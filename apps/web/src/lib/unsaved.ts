import { useSyncExternalStore } from "react"
import { api } from "./api"
import { Drafts } from "./drafts"
import { onVaultEvent } from "./events"
import { Pages } from "./pages"

export const drafts = new Drafts(api, localStorage, new Pages(new BroadcastChannel("fermate.pages")))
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
