import type { VaultEvent } from "@fermate/core"
import { keepLineBreaks } from "../editor/lines"
import { ApiError, type api } from "./api"
import type { Pages } from "./pages"

const TYPING_MS = 700
const RETRY_MS = 5000
const MOVE_MS = 500
const PREFIX = "fermate.draft."

type Disk = Pick<typeof api, "file" | "save" | "rename" | "renameFolder" | "trash">
type Show = (text: string, undoable: boolean) => void

interface Version {
  /** With "\n" as line ending, as the editor has it. Undefined if only the hash is known. */
  text?: string
  /** Null if there is no such file. */
  hash: string | null
  /** With the line breaks it has on disk. */
  content: string
}

export interface Draft {
  path: string
  text: string
  /** The version on disk that `text` goes back to. */
  base: Version
  /** Sent without an answer so far, so it may be on disk. It is sent again until there is an answer. */
  sent?: string
  /** What another program wrote while there was unsaved text. Nothing is saved until the user has chosen. */
  theirs?: Version
  failed?: Error
  saving: boolean
  missing: boolean
  editors: Set<Show>
  /** Where the user was typing when the note got another path. */
  cursor?: { anchor: number; head: number }
  timer?: ReturnType<typeof setTimeout>
  key: string
  /** The browser had no room to keep the text. */
  notKept?: boolean
}

const version = (content: string, hash: string): Version => ({ text: content.replace(/\r\n?/g, "\n"), hash, content })
const unsaved = (d: Draft) => d.text !== d.base.text || d.sent !== undefined
const plain = (value: string) => value.trim().replace(/^(["'])(.*)\1$/, "$2")
/** A name as a value of YAML, with quotes only where it needs them. */
export const yaml = (name: string) => (/^\p{L}[\p{L}\p{N} ()-]*$/u.test(name) && !/^(true|false|null|yes|no|on|off)$/i.test(name) ? name : JSON.stringify(name))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export const statusOf = (d: Draft) => (d.theirs ? "conflict" : d.saving ? "saving" : unsaved(d) ? "unsaved" : "saved")

/** Owns the text of all open notes. Saves, renames and looks at the disk run one after the other. */
export class Drafts {
  /** Changes with everything that a page shows, except the text. */
  version = 0
  private readonly drafts = new Map<string, Draft>()
  private readonly listeners = new Set<() => void>()
  private queue: Promise<unknown> = Promise.resolve()
  private written: { path: string; hash: string; at: number }[] = []
  /** Until then the text that another page kept may be missing. */
  private restored: Promise<void> = Promise.resolve()

  constructor(
    private readonly disk: Disk,
    private readonly storage: Storage,
    private readonly pages: Pick<Pages, "id" | "open">,
  ) {}

  readonly subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  get(path: string): Draft | undefined {
    return this.drafts.get(path)
  }

  async load(path: string): Promise<Draft> {
    await this.restored
    const known = this.drafts.get(path)
    if (known) return known
    const { content, hash } = await this.disk.file(path)
    return this.drafts.get(path) ?? this.add(path, version(content, hash))
  }

  attach(d: Draft, show: Show): void {
    d.editors.add(show)
    this.drafts.set(d.path, d)
    this.changed()
  }

  release(d: Draft, show: Show): void {
    d.editors.delete(show)
    void this.run(() => this.save(d))
  }

  keepCursor(d: Draft, { anchor, head }: { anchor: number; head: number }): void {
    d.cursor = { anchor, head }
  }

  change(d: Draft, text: string, from?: Show): void {
    const before = unsaved(d)
    d.text = text
    for (const show of d.editors) if (show !== from) show(text, false)
    clearTimeout(d.timer)
    d.timer = setTimeout(() => void this.run(() => this.save(d)), TYPING_MS)
    if (before !== unsaved(d)) this.changed()
  }

  saveAll(): Promise<void> {
    return this.whenSaved(async () => {})
  }

  /** Does nothing if the note cannot be saved. The page says why. */
  rename(from: string, to: string) {
    return this.whenSaved(async () => {
      const kept = this.drafts.get(from)
      if (kept?.theirs || kept?.failed) return
      const r = await this.disk.rename(from, to)
      const d = this.drafts.get(from)
      if (d) await this.follow(d, r.path)
      return r
    })
  }

  renameFolder(from: string, to: string) {
    return this.whenSaved(async () => {
      const r = await this.disk.renameFolder(from, to)
      const folder = to.split("/").filter((p) => p && p !== ".").join("/")
      for (const d of [...this.drafts.values()]) {
        if (!d.path.startsWith(`${from}/`)) continue
        const path = folder + d.path.slice(from.length)
        // A note that was deleted before is not moved.
        if (r.moved.includes(path)) await this.follow(d, path)
      }
      return r
    })
  }

  /** The title inside of a note follows a new name, if it was the same as the old one. */
  async retitle(path: string, from: string, to: string): Promise<void> {
    const d = await this.load(path)
    if (d.theirs) return
    const text = d.text
      .replace(/^---\n[^]*?\n---(?=\n|$)/, (properties) => properties.replace(/^title: *(.*)$/m, (line, title: string) => (plain(title) === from ? `title: ${yaml(to)}` : line)))
      .replace(/^# +(.*?) *$/m, (line, title: string) => (title === from ? `# ${to}` : line))
    if (text !== d.text) this.change(d, text)
  }

  /** Returns the last text of the note, also one that could not be saved, so that the note can be made again. */
  trash(path: string) {
    return this.whenSaved(async () => {
      const { content } = await this.disk.file(path)
      await this.disk.trash(path)
      const d = this.drafts.get(path)
      const last = d && unsaved(d) ? keepLineBreaks(content, d.text) : content
      if (d) this.discard(d)
      return { content: last }
    })
  }

  keepMine(d: Draft): void {
    if (!d.theirs) return
    d.base = { ...d.theirs, content: (d.theirs.hash === null ? d.base : d.theirs).content }
    d.theirs = undefined
    void this.run(() => this.save(d))
  }

  takeTheirs(d: Draft): void {
    if (!d.theirs) return
    if (d.theirs.hash === null) return this.discard(d)
    this.take(d, d.theirs, true)
    this.storage.removeItem(d.key)
    this.changed()
  }

  /** Notes whose text could not be saved and that no editor shows. */
  waiting(): Draft[] {
    return [...this.drafts.values()].filter((d) => !d.editors.size && (d.theirs || d.failed))
  }

  event(e: VaultEvent | { type: "reconnect" }): void {
    if (e.type === "reconnect") {
      for (const d of this.drafts.values()) this.look(d, () => true)
      this.restore()
    }
    if (e.type !== "file") return
    const now = Date.now()
    this.written = this.written.filter((w) => now - w.at < 10 * MOVE_MS)
    if (e.hash && !e.deleted) this.written.push({ path: e.path, hash: e.hash, at: now })
    const d = this.drafts.get(e.path)
    // The event of an own save can come before its answer, so this is decided after the save.
    if (d) this.look(d, () => d.path === e.path && (!e.hash || e.hash !== (d.theirs ?? d.base).hash))
  }

  /** For a page that is closed or hidden. False if the browser has no room for the text. */
  keep(): boolean {
    const kept = [...this.drafts.values()].filter(unsaved).map((d) => this.store(d))
    void this.saveAll()
    return !kept.includes(false)
  }

  /** Goes on with the text of pages that are gone. One that is still open saves its own. */
  restore(): void {
    this.restored = this.takeOver()
    void this.restored.then(() => this.saveAll())
  }

  private async takeOver(): Promise<void> {
    const kept = () =>
      Array.from({ length: this.storage.length }, (_, i) => this.storage.key(i)!)
        .filter((key) => key.startsWith(PREFIX))
        .map((key) => ({ key, page: key.slice(PREFIX.length).split(".")[0] }))
        .filter(({ page }) => page !== this.pages.id)
    if (!kept().length) return
    const open = await this.pages.open()
    for (const { key, page } of kept()) {
      if (open.has(page)) continue
      const { hash, content, ...own } = JSON.parse(this.storage.getItem(key)!) as { path?: string; text?: string; sent?: string; hash: string | null; content: string }
      // Until December 2026 the key had the path, and `content` was what was typed.
      const { path = key.slice(PREFIX.length), text = version(content, "").text!, sent } = own
      // Two pages kept their own text of this note. The second one waits for the next time.
      if (this.drafts.has(path)) continue
      const d = this.add(path, { hash, content })
      d.text = text
      d.sent = sent
      this.storage.removeItem(key)
      this.store(d)
    }
  }

  private add(path: string, base: Version): Draft {
    const d: Draft = { path, text: base.text ?? "", base, saving: false, missing: false, editors: new Set(), key: `${PREFIX}${this.pages.id}.${Math.random().toString(36).slice(2)}` }
    this.drafts.set(path, d)
    return d
  }

  private changed(): void {
    this.version++
    for (const l of this.listeners) l()
  }

  private run<T>(job: () => Promise<T>): Promise<T> {
    const done = this.queue.then(job)
    this.queue = done
      .catch(() => {})
      .then(() => {
        for (const d of this.drafts.values()) if (!d.editors.size && !unsaved(d)) this.drafts.delete(d.path)
      })
    return done
  }

  /** A rename also changes links in other notes, so all of them are saved first. */
  private whenSaved<T>(job: () => Promise<T>): Promise<T> {
    return this.run(async () => {
      for (const d of [...this.drafts.values()]) await this.save(d)
      return job()
    })
  }

  private async save(d: Draft): Promise<void> {
    clearTimeout(d.timer)
    while (unsaved(d) && !d.theirs) {
      d.sent ??= d.text
      d.saving = true
      this.changed()
      try {
        await this.send(d, d.sent)
        d.failed = undefined
      } catch (e) {
        d.failed = e as Error
        clearTimeout(d.timer)
        d.timer = setTimeout(() => void this.run(() => this.save(d)), RETRY_MS)
        break
      } finally {
        d.saving = false
      }
    }
    if (unsaved(d)) this.store(d)
    else {
      d.failed = undefined
      this.storage.removeItem(d.key)
    }
    this.changed()
  }

  private async send(d: Draft, text: string): Promise<void> {
    const content = keepLineBreaks(d.base.content, text)
    try {
      const r = await this.disk.save(d.path, content, d.base.hash)
      d.base = { text, hash: r.hash, content }
      d.sent = undefined
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e
      if (e.body.hash) this.compare(d, version(String(e.body.current), String(e.body.hash)))
      else await this.check(d)
    }
  }

  private look(d: Draft, needed: () => boolean): void {
    void this.run(async () => {
      // The event of an own deletion comes before its answer, and after that nobody has the note any more.
      if (this.drafts.get(d.path) !== d || !needed()) return
      // Without an answer this is done again after the reconnect.
      await this.check(d).catch(() => {})
      await this.save(d)
    })
  }

  private async check(d: Draft): Promise<void> {
    let disk = await this.read(d.path)
    if (disk.hash === null) {
      // The event for the new path of a note can come after the one for the old path.
      await sleep(MOVE_MS)
      const { hash } = d.theirs ?? d.base
      const name = d.path.split("/").pop()
      const places = this.written.filter((w) => w.hash === hash && !this.drafts.has(w.path))
      const to = places.find((w) => w.path.split("/").pop() === name) ?? places.at(-1)
      if (to) this.move(d, to.path)
      disk = await this.read(d.path)
    }
    this.compare(d, disk)
    this.changed()
  }

  private async read(path: string): Promise<Version> {
    try {
      const { content, hash } = await this.disk.file(path)
      return version(content, hash)
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return { text: "", hash: null, content: "" }
      throw e
    }
  }

  private compare(d: Draft, disk: Version): void {
    const own = d.text !== d.base.text
    d.missing = disk.hash === null && !own
    if (disk.hash === null) {
      d.theirs = own ? disk : undefined
      d.sent = undefined
    } else if (disk.text === d.text || disk.text === d.sent) {
      d.base = disk
      d.sent = d.theirs = undefined
    } else if (disk.hash === d.base.hash) d.theirs = undefined
    else if (own) {
      d.theirs = disk
      d.sent = undefined
    } else this.take(d, disk, false)
  }

  private take(d: Draft, disk: Version, undoable: boolean): void {
    d.base = disk
    d.text = disk.text!
    d.sent = d.theirs = d.failed = undefined
    for (const show of d.editors) show(d.text, undoable)
  }

  private move(d: Draft, to: string): void {
    this.drafts.delete(d.path)
    d.path = to
    this.drafts.set(to, d)
    if (unsaved(d)) this.store(d)
    this.changed()
  }

  /** A move can change links in the note itself, and the event for it came before the new path was known. */
  private async follow(d: Draft, to: string): Promise<void> {
    this.move(d, to)
    await this.check(d).catch(() => {})
  }

  private discard(d: Draft): void {
    clearTimeout(d.timer)
    d.base = { ...d.base, text: d.text }
    d.sent = d.theirs = d.failed = undefined
    d.missing = true
    this.drafts.delete(d.path)
    this.storage.removeItem(d.key)
    this.changed()
  }

  private store(d: Draft): boolean {
    const { hash, content } = d.base
    try {
      this.storage.setItem(d.key, JSON.stringify({ path: d.path, text: d.text, sent: d.sent, hash, content: content.includes("\r") ? content : "" }))
      d.notKept = false
    } catch {
      d.notKept = true
    }
    return !d.notKept
  }
}
