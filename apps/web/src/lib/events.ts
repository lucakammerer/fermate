import type { VaultEvent } from "@gyrus/core"
import { useEffect, useRef } from "react"

type Listener = (e: VaultEvent) => void
const listeners = new Set<Listener>()
let source: EventSource | undefined

function connect() {
  if (source || typeof EventSource === "undefined") return
  source = new EventSource("/api/events")
  source.onmessage = (m) => {
    const e = JSON.parse(m.data) as VaultEvent
    for (const l of listeners) l(e)
  }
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
