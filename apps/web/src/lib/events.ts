import type { VaultEvent } from "@gyrus/core"
import { useEffect, useRef } from "react"

/** Where a file is after a rename, or nothing if it did not move. */
export type PlaceOf = (path: string) => string | undefined
type AppEvent = VaultEvent | { type: "moved"; placeOf: PlaceOf }
type Listener = (e: AppEvent) => void
const listeners = new Set<Listener>()
let source: EventSource | undefined

export const announce = (e: AppEvent) => {
  for (const l of listeners) l(e)
}

function connect() {
  if (source || typeof EventSource === "undefined") return
  source = new EventSource("/api/events")
  source.onmessage = (m) => announce(JSON.parse(m.data) as VaultEvent)
}

export function useVaultEvents(fn: Listener) {
  const ref = useRef(fn)
  useEffect(() => {
    ref.current = fn
  })
  useEffect(() => {
    connect()
    const l: Listener = (e) => ref.current(e)
    listeners.add(l)
    return () => void listeners.delete(l)
  }, [])
}
