import type { VaultEvent } from "@fermate/core"
import { useEffect, useRef } from "react"
import { base } from "./base"

/** After a reconnect anything can have changed, as the events in between are lost. */
export type LiveEvent = VaultEvent | { type: "reconnect" }
type Listener = (e: LiveEvent) => void
const listeners = new Set<Listener>()
let source: EventSource | undefined
let lost = false

const emit: Listener = (e) => {
  for (const l of listeners) l(e)
}

function connect() {
  if (source || typeof EventSource === "undefined") return
  source = new EventSource(`${base}/api/events`)
  source.onmessage = (m) => emit(JSON.parse(m.data) as VaultEvent)
  source.onopen = () => {
    if (lost) emit({ type: "reconnect" })
    lost = false
  }
  source.onerror = () => {
    lost = true
    // The browser tries again by itself, but not after an answer like 502.
    if (source?.readyState !== EventSource.CLOSED) return
    source = undefined
    setTimeout(connect, 5000)
  }
}

export function onVaultEvent(fn: Listener): () => void {
  connect()
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

export function useVaultEvents(fn: Listener) {
  const ref = useRef(fn)
  useEffect(() => {
    ref.current = fn
  })
  useEffect(() => onVaultEvent((e) => ref.current(e)), [])
}
