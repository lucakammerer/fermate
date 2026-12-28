import { useSyncExternalStore } from "react"
import type { LucideIcon } from "lucide-react"

/** One after the other: a question waits until the one before it is answered. */
export function queue<T extends object>() {
  let all: T[] = []
  const subs = new Set<() => void>()
  const set = (next: T[]) => {
    all = next
    for (const s of subs) s()
  }
  return {
    add: (x: T) => set([...all, x]),
    drop: (x: T) => set(all.filter((y) => y !== x)),
    use: (): T | undefined => useSyncExternalStore((s) => (subs.add(s), () => void subs.delete(s)), () => all[0]),
  }
}

interface Answer {
  name: string
  place: string
}

let count = 0

/** Asks for a name with `label`, for a place with `places`, for a yes with neither, and only tells something without `action`. */
export interface Dialog {
  id: number
  title?: string
  text?: string
  error?: Error
  label?: string
  value?: string
  places?: { label: string; value: string; options: readonly (readonly [value: string, label: string])[] }
  action?: string
  danger?: boolean
  answer: (value: Answer | null) => void
}

export const dialogs = queue<Dialog>()

const show = (d: Omit<Dialog, "id" | "answer">) =>
  new Promise<Answer | null>((resolve) => {
    const dialog: Dialog = { ...d, id: ++count, answer: (value) => (dialogs.drop(dialog), resolve(value)) }
    dialogs.add(dialog)
  })

type Question = Pick<Dialog, "title" | "text" | "label" | "value" | "places" | "action">

/** The typed name without spaces around it. Null if the question was closed. */
export const ask = async (d: Question): Promise<string | null> => (await show(d))?.name ?? null
export const askPlace = (d: Question): Promise<Answer | null> => show(d)
export const sure = async (d: { title: string; text?: string; action: string; danger?: boolean }): Promise<boolean> => (await show(d)) !== null
export const tell = (error: Error): void => void show({ error })

export interface MenuItem {
  label: string
  icon?: LucideIcon
  danger?: boolean
  run: () => void
}

export interface Menu {
  id: number
  /** What it opens at: a button, or the pointer. */
  at: Pick<DOMRect, "left" | "right" | "top" | "bottom">
  button?: Element
  /** `false` is left out, so that an item can depend on something. */
  items: (MenuItem | "line" | false)[]
}

export const menus = queue<Menu>()

/** Opens a menu below a button or at the pointer. */
export function openMenu(e: { currentTarget: EventTarget; clientX: number; clientY: number; type: string; preventDefault: () => void }, items: Menu["items"]): void {
  e.preventDefault()
  const button = e.type === "contextmenu" ? undefined : (e.currentTarget as Element)
  menus.add({ id: ++count, at: button?.getBoundingClientRect() ?? { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }, button, items })
}

/** The list of keyboard shortcuts. */
export const helps = queue<object>()
export const openHelp = (): void => helps.add({})

/** Appearance and language, a layer above whatever page is shown. */
export const settings = queue<object>()
export const openSettings = (): void => settings.add({})

export interface Note {
  id: number
  text: string
  /** Takes back what was done. */
  undo?: () => void
}

const notes = queue<Note>()
let latest: Note | undefined
export const useSaid = () => notes.use()

/** A short word that something worked, where the page does not show it by itself. With `undo` it stays until there was time to read and to press. */
export function say(text: string, undo?: () => void): void {
  if (latest) notes.drop(latest)
  const note: Note = { id: ++count, text, undo: undo && (() => (notes.drop(note), undo())) }
  latest = note
  notes.add(note)
  setTimeout(() => notes.drop(note), undo ? 8000 : 2800)
}
