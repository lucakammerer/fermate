import { type PlaceOf, announce } from "./events"

/** What was typed into a note and is not in the vault yet, and the note on the disk that it was typed into. */
export interface Draft {
  content: string
  hash: string | null
}

const PREFIX = "gyrus.draft."

export const readDraft = (path: string): Draft | null => JSON.parse(localStorage.getItem(PREFIX + path) ?? "null")

/** Browsers have room for 5 MB. If that is full, the draft before this one stays. */
export const keepDraft = (path: string, draft: Draft): boolean => {
  try {
    localStorage.setItem(PREFIX + path, JSON.stringify(draft))
    return true
  } catch {
    return false
  }
}

/** Another tab may have replaced the draft by its own, which stays. */
export const dropDraft = (path: string, draft: Draft | null) => {
  if (draft && localStorage.getItem(PREFIX + path) === JSON.stringify(draft)) localStorage.removeItem(PREFIX + path)
}

/** After a rename, drafts and open notes go where their files went. */
export function follow(placeOf: PlaceOf) {
  for (const key of Object.keys(localStorage)) {
    const place = key.startsWith(PREFIX) && placeOf(key.slice(PREFIX.length))
    if (!place) continue
    const draft = localStorage.getItem(key)!
    localStorage.removeItem(key)
    localStorage.setItem(PREFIX + place, draft)
  }
  announce({ type: "moved", placeOf })
}
