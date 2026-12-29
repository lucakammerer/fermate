import type { VaultEvent } from "@fermate/core"
import { useEffect, useRef } from "react"
import { cameWithData, forgetAhead } from "./api"
import { base } from "./base"
import { demoIsOver } from "./demo"

/** After a reconnect, and after the start of a page that came with its data, anything can have changed, as the events in between are lost. */
export type LiveEvent = VaultEvent | { type: "reconnect" }
type Listener = (e: LiveEvent) => void
/** Whether there can be a file now that was not there before. */
export const mayBring = (e: LiveEvent, path: string): boolean => e.type === "reconnect" || (e.type === "file" && e.path === path && !e.deleted)
const listeners = new Set<Listener>()
let source: EventSource | undefined
let lost = cameWithData

const emit: Listener = (e) => {
  forgetAhead()
  for (const l of listeners) l(e)
}

// A connection can look open long after the network has gone.
globalThis.window?.addEventListener("online", () => emit({ type: "reconnect" }))

function connect() {
  if (source || typeof EventSource === "undefined") return
  source = new EventSource(`${base}/api/events`)
  source.onmessage = (m) => {
    const event = JSON.parse(m.data) as VaultEvent | { type: "demo_over" }
    if (event.type === "demo_over") demoIsOver(event.type)
    else emit(event)
  }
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
