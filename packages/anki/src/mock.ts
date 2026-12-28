import { type Server, createServer } from "node:http"
import type { AddressInfo } from "node:net"

interface Note {
  model: string
  fields: Record<string, string>
  cards: number[]
}

const OWN = ["Front", "Back", "Key", "Source"]
const ORDER: Record<string, string[]> = { Fermate: OWN, Gyrus: OWN, Basic: ["Front", "Back"] }

export class MockAnki {
  decks = new Set(["Default"])
  models = new Set(["Basic"])
  notes = new Map<number, Note>()
  cards = new Map<number, { note: number; deck: string; due?: string }>()
  revlog: number[][] = []
  calls: string[] = []
  private id = 1_700_000_000_000
  private server?: Server

  addNote(model: string, deck: string, fields: Record<string, string>): number {
    const nid = ++this.id
    const cid = ++this.id
    this.decks.add(deck)
    this.notes.set(nid, { model, fields: { ...fields }, cards: [cid] })
    this.cards.set(cid, { note: nid, deck })
    return nid
  }

  private find(query: string): number[] {
    const model = /"note:([^"]+)"/.exec(query)?.[1]
    const key = /"Key:([^"]+)"/.exec(query)?.[1]
    const deck = /"deck:([^"]+)"/.exec(query)?.[1]
    return [...this.notes]
      .filter(([, n]) => (!model || n.model === model) && (!key || n.fields.Key === key))
      .filter(([, n]) => !deck || n.cards.some((c) => { const d = this.cards.get(c)!.deck; return d === deck || d.startsWith(`${deck}::`) }))
      .map(([id]) => id)
  }

  private handle(action: string, p: Record<string, unknown>): unknown {
    switch (action) {
      case "deckNames":
        return [...this.decks]
      case "modelNames":
        return [...this.models]
      case "createModel":
        this.models.add(p.modelName as string)
        return {}
      case "createDeck":
        this.decks.add(p.deck as string)
        return 1
      case "findNotes":
        return this.find(p.query as string)
      case "notesInfo":
        return (p.notes as number[]).map((id) => {
          const n = this.notes.get(id)
          if (!n) return {}
          const order = ORDER[n.model] ?? Object.keys(n.fields)
          return { noteId: id, modelName: n.model, cards: n.cards, fields: Object.fromEntries(order.map((f, i) => [f, { value: n.fields[f] ?? "", order: i }])) }
        })
      case "addNotes":
        return (p.notes as { deckName: string; modelName: string; fields: Record<string, string> }[]).map((n) => this.addNote(n.modelName, n.deckName, n.fields))
      case "updateNoteFields": {
        const { id, fields } = p.note as { id: number; fields: Record<string, string> }
        Object.assign(this.notes.get(id)!.fields, fields)
        return null
      }
      case "changeDeck":
        for (const c of p.cards as number[]) this.cards.get(c)!.deck = p.deck as string
        return null
      case "deleteNotes":
        for (const id of p.notes as number[]) {
          for (const c of this.notes.get(id)?.cards ?? []) this.cards.delete(c)
          this.notes.delete(id)
        }
        return null
      case "cardsInfo":
        return (p.cards as number[]).map((c) => ({ cardId: c, note: this.cards.get(c)?.note, deckName: this.cards.get(c)?.deck }))
      case "cardReviews":
        return this.revlog.filter((r) => r[0] >= (p.startID as number) && this.cards.get(r[1])?.deck === p.deck)
      case "setDueDate":
        for (const c of p.cards as number[]) this.cards.get(c)!.due = p.days as string
        return true
      default:
        throw new Error(`unsupported action ${action}`)
    }
  }

  async listen(): Promise<string> {
    this.server = createServer((req, res) => {
      let body = ""
      req.on("data", (d) => (body += d))
      req.on("end", () => {
        const { action, params } = JSON.parse(body) as { action: string; params: Record<string, unknown> }
        this.calls.push(action)
        let out: { result: unknown; error: string | null }
        try {
          out = { result: this.handle(action, params ?? {}), error: null }
        } catch (e) {
          out = { result: null, error: (e as Error).message }
        }
        res.setHeader("Content-Type", "application/json")
        res.end(JSON.stringify(out))
      })
    })
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", r))
    return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`
  }

  close(): void {
    this.server?.close()
  }
}
