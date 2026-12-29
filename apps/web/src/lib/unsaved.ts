import { useSyncExternalStore } from "react"
import { Answers } from "./answers"
import { api } from "./api"
import { base } from "./base"
import { isDemo } from "./demo"
import { Drafts } from "./drafts"
import { onVaultEvent } from "./events"
import { Pages } from "./pages"

// The next visit to the demo gets another copy of the notes.
const storage = isDemo ? sessionStorage : localStorage
const pages = new Pages(new BroadcastChannel("fermate.pages"))
export const drafts = new Drafts(api, storage, pages)
export const answers = new Answers(api, storage, pages)
drafts.restore()
void answers.restore()
onVaultEvent((e) => {
  drafts.event(e)
  if (e.type === "reconnect") void answers.restore()
})
window.addEventListener("online", () => void drafts.saveAll())

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") drafts.keep()
})
window.addEventListener("pagehide", () => drafts.keep())
window.addEventListener("beforeunload", (e) => {
  if (!drafts.keep()) e.preventDefault()
})

export const useDrafts = () => useSyncExternalStore(drafts.subscribe, () => drafts.version)

/** A title that somebody was typing when its page went. The next page gives it to the file. */
interface LeftTitle {
  path: string
  from: string
  now: string
}
const TITLE = `fermate.title${base}`
export function leaveTitle(left: LeftTitle): void {
  try {
    storage.setItem(TITLE, JSON.stringify(left))
  } catch {
    // Without room only the name of the file stays as it was. The text has its title.
  }
}
/** The name that a file is getting, until it has it. Its note may be gone from the screen, and a reload breaks the request off before the page goes. */
export const renaming: { title?: LeftTitle } = {}
window.addEventListener("pagehide", () => renaming.title && leaveTitle(renaming.title))
export function takeTitle(): LeftTitle | null {
  const left = JSON.parse(storage.getItem(TITLE) ?? "null") as LeftTitle | null
  storage.removeItem(TITLE)
  return left
}
