import type { Card } from "./cards"
import type { Grade4, State } from "./schedule"

export interface FileInfo {
  path: string
  kind: "note" | "pdf" | "asset"
  title: string
  mtime: number
  size: number
  hash?: string
  /** How many cards are in it. */
  cards: number
}

export interface CardRow extends Card {
  course?: string
}

export interface DueCard extends CardRow {
  state: State
  due?: string
  reps: number
  intervals: Record<Grade4, string>
}

export interface SearchHit {
  path: string
  title: string
  line: number
  blockId?: string
  snippet: string
}

export interface Backlink {
  path: string
  title: string
  line: number
  text: string
}

export type VaultEvent =
  | { type: "file"; path: string; hash?: string; deleted?: boolean }
  | { type: "reviews" }
