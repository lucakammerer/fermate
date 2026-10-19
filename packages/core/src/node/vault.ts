import { EventEmitter } from "node:events"
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, openSync, readSync, closeSync, fstatSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { type FSWatcher, watch } from "chokidar"
import { type Card, cardsFromNote, hashString } from "../cards"
import { type Course, courseFromNote, courseOf, examStart, isCourseFile } from "../course"
import { findBlockById, insertBlockId, lineEnding, newBlockId, replaceBlockText } from "../edit"
import { basename, parseBlocks, parseNote } from "../markdown"
import {
  type CardState,
  type Grade4,
  type LogEntry,
  type Review,
  type ScheduleOpts,
  State,
  applyReview,
  isUndo,
  newId,
  preview,
  replay,
} from "../schedule"
import { type Stats, computeStats, endOfDay, newIntroducedToday, newPerDay, studyPlan } from "../stats"
import { ConflictError, Mutex, atomicWrite, sha1 } from "./fs"

export interface VaultOptions {
  watch?: boolean
  now?: () => Date
}

export interface FileInfo {
  path: string
  kind: "note" | "pdf" | "asset"
  title: string
  mtime: number
  size: number
  hash?: string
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

const SCHEMA = 3
const IGNORE = new Set(["node_modules"])
const noteKind = (p: string): FileInfo["kind"] => (/\.md$/i.test(p) ? "note" : /\.pdf$/i.test(p) ? "pdf" : "asset")

export class NotFoundError extends Error {}

export class Vault extends EventEmitter {
  readonly dir: string
  private db: DatabaseSync
  private mutex = new Mutex()
  private watcher?: FSWatcher
  private entries: LogEntry[] = []
  private states = new Map<string, CardState>()
  private reviewOffset = 0
  private lastTs = ""
  private cardCache?: CardRow[]
  private cardMap?: Map<string, CardRow>
  private assigned = new Map<string, string>()
  courses: Course[] = []
  readonly now: () => Date

  private constructor(
    readonly root: string,
    opts: VaultOptions,
  ) {
    super()
    this.now = opts.now ?? (() => new Date())
    this.dir = join(root, ".gyrus")
    mkdirSync(this.dir, { recursive: true })
    this.db = this.openDb()
  }

  static async open(root: string, opts: VaultOptions = {}): Promise<Vault> {
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`Vault not found: ${root}`)
    const v = new Vault(root, opts)
    v.sync()
    v.loadReviews()
    if (opts.watch) await v.startWatching()
    return v
  }

  private openDb(): DatabaseSync {
    const file = join(this.dir, "index.db")
    let db = new DatabaseSync(file)
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;")
    const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version
    if (version !== SCHEMA) {
      db.close()
      for (const f of ["index.db", "index.db-wal", "index.db-shm"]) if (existsSync(join(this.dir, f))) unlinkSync(join(this.dir, f))
      db = new DatabaseSync(file)
      db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        CREATE TABLE files (path TEXT PRIMARY KEY, kind TEXT, title TEXT, mtime REAL, size INTEGER, hash TEXT, fm TEXT, tags TEXT);
        CREATE TABLE ids (bid TEXT, path TEXT, line INTEGER);
        CREATE INDEX ids_bid ON ids(bid);
        CREATE INDEX ids_path ON ids(path);
        CREATE TABLE links (path TEXT, target TEXT, line INTEGER, embed INTEGER);
        CREATE INDEX links_target ON links(target);
        CREATE INDEX links_path ON links(path);
        CREATE TABLE cards (key TEXT PRIMARY KEY, path TEXT, data TEXT);
        CREATE INDEX cards_path ON cards(path);
        CREATE TABLE reviews (id TEXT PRIMARY KEY, key TEXT, rating INTEGER, ts TEXT, ms INTEGER, src TEXT, undone INTEGER DEFAULT 0);
        CREATE VIRTUAL TABLE fts USING fts5(title, text, path UNINDEXED, line UNINDEXED, bid UNINDEXED, tokenize = "unicode61 remove_diacritics 2");
        PRAGMA user_version = ${SCHEMA};
      `)
    }
    return db
  }

  abs(rel: string): string {
    const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "")
    const full = join(this.root, clean)
    if (relative(this.root, full).startsWith("..") || clean.split("/").some((p) => p.startsWith(".") && p !== ".")) {
      throw new Error(`Invalid path: ${rel}`)
    }
    return full
  }

  private walk(dir = this.root, out: string[] = []): string[] {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") || IGNORE.has(e.name)) continue
      const full = join(dir, e.name)
      if (e.isDirectory()) this.walk(full, out)
      else if (e.isFile()) out.push(relative(this.root, full).split(sep).join("/"))
    }
    return out
  }

  sync(): void {
    const seen = new Set<string>()
    const known = new Map(
      (this.db.prepare("SELECT path, mtime, size FROM files").all() as { path: string; mtime: number; size: number }[]).map((r) => [r.path, r]),
    )
    this.db.exec("BEGIN")
    try {
      for (const rel of this.walk()) {
        seen.add(rel)
        const st = statSync(join(this.root, rel))
        const k = known.get(rel)
        if (k && k.mtime === st.mtimeMs && k.size === st.size) continue
        this.indexFile(rel, st.mtimeMs, st.size)
      }
      for (const rel of known.keys()) if (!seen.has(rel)) this.removeFile(rel)
      this.db.exec("COMMIT")
    } catch (e) {
      this.db.exec("ROLLBACK")
      throw e
    }
    this.loadCourses()
  }

  private removeFile(rel: string): void {
    for (const t of ["files", "ids", "links", "cards", "fts"]) this.db.prepare(`DELETE FROM ${t} WHERE path = ?`).run(rel)
    this.cardCache = undefined
  }

  private indexFile(rel: string, mtime: number, size: number, content?: string): string | undefined {
    const kind = noteKind(rel)
    this.removeFile(rel)
    if (kind !== "note") {
      this.db.prepare("INSERT INTO files VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL)").run(rel, kind, rel.split("/").pop()!, mtime, size)
      return undefined
    }
    const text = content ?? readFileSync(join(this.root, rel), "utf8")
    const hash = sha1(text)
    const note = parseNote(rel, text)
    this.db.prepare("INSERT INTO files VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(rel, kind, note.title, mtime, size, hash, JSON.stringify(note.frontmatter), JSON.stringify(note.tags))
    const ids = this.db.prepare("INSERT INTO ids VALUES (?, ?, ?)")
    const fts = this.db.prepare("INSERT INTO fts VALUES (?, ?, ?, ?, ?)")
    for (const b of note.blocks) {
      if (b.id) ids.run(b.id, rel, b.line)
      if (b.kind === "blank" || b.kind === "frontmatter") continue
      const body = b.text || text.slice(b.start, b.end)
      if (body.trim()) fts.run(note.title, body, rel, b.line, b.id ?? null)
    }
    if (!note.blocks.some((b) => b.kind !== "blank" && b.kind !== "frontmatter")) fts.run(note.title, "", rel, 0, null)
    const link = this.db.prepare("INSERT INTO links VALUES (?, ?, ?, ?)")
    for (const l of note.links) link.run(rel, normTarget(l.target), l.line, l.embed ? 1 : 0)
    const card = this.db.prepare("INSERT OR IGNORE INTO cards VALUES (?, ?, ?)")
    for (const c of cardsFromNote(rel, note, text)) card.run(c.key, rel, JSON.stringify(c))
    this.cardCache = undefined
    return hash
  }

  private loadCourses(): void {
    const rows = this.db.prepare("SELECT path, title, fm FROM files WHERE path = 'course.md' OR path LIKE '%/course.md'").all() as {
      path: string
      title: string
      fm: string
    }[]
    this.courses = rows.filter((r) => isCourseFile(r.path)).map((r) => courseFromNote(r.path, JSON.parse(r.fm), r.title))
    this.courses.sort((a, b) => a.title.localeCompare(b.title))
    this.cardCache = undefined
    if (this.entries.length) this.states = replay(this.entries, (k) => this.optsFor(k))
  }

  reindex(rel: string): { hash?: string; changed: boolean } {
    const full = join(this.root, rel)
    if (!existsSync(full)) {
      const had = this.db.prepare("SELECT 1 FROM files WHERE path = ?").get(rel)
      this.removeFile(rel)
      if (isCourseFile(rel)) this.loadCourses()
      return { changed: !!had }
    }
    const st = statSync(full)
    const prev = this.db.prepare("SELECT hash, mtime, size FROM files WHERE path = ?").get(rel) as { hash: string; mtime: number; size: number } | undefined
    if (noteKind(rel) === "note") {
      const text = readFileSync(full, "utf8")
      const hash = sha1(text)
      if (prev?.hash === hash) {
        this.db.prepare("UPDATE files SET mtime = ?, size = ? WHERE path = ?").run(st.mtimeMs, st.size, rel)
        return { hash, changed: false }
      }
      this.db.exec("BEGIN")
      try {
        this.indexFile(rel, st.mtimeMs, st.size, text)
        this.db.exec("COMMIT")
      } catch (e) {
        this.db.exec("ROLLBACK")
        throw e
      }
      if (isCourseFile(rel)) this.loadCourses()
      return { hash, changed: true }
    }
    if (prev && prev.mtime === st.mtimeMs && prev.size === st.size) return { changed: false }
    this.indexFile(rel, st.mtimeMs, st.size)
    return { changed: true }
  }

  private async startWatching(): Promise<void> {
    this.watcher = watch(this.root, {
      ignoreInitial: true,
      ignored: (p: string) => {
        const rel = relative(this.root, p)
        if (rel === "") return false
        if (rel === join(".gyrus", "reviews.jsonl") || rel === ".gyrus") return false
        return rel.split(sep).some((s) => s.startsWith(".") || IGNORE.has(s))
      },
      awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 20 },
    })
    const onFile = (p: string) => {
      const rel = relative(this.root, p).split(sep).join("/")
      if (rel === ".gyrus/reviews.jsonl") {
        if (this.loadReviews()) this.emit("event", { type: "reviews" } satisfies VaultEvent)
        return
      }
      void this.mutex.run(rel, () => {
        const r = this.reindex(rel)
        if (r.changed) this.emit("event", { type: "file", path: rel, hash: r.hash, deleted: !r.hash && noteKind(rel) === "note" } satisfies VaultEvent)
      })
    }
    this.watcher.on("add", onFile).on("change", onFile).on("unlink", onFile)
    await new Promise<void>((res) => this.watcher!.once("ready", () => res()))
  }

  async close(): Promise<void> {
    await this.watcher?.close()
    this.db.close()
  }

  private get reviewsFile(): string {
    return join(this.dir, "reviews.jsonl")
  }

  loadReviews(): boolean {
    if (!existsSync(this.reviewsFile)) return false
    const fd = openSync(this.reviewsFile, "r")
    let chunk: string
    try {
      const size = fstatSync(fd).size
      if (size < this.reviewOffset) {
        this.reviewOffset = 0
        this.entries = []
      }
      if (size === this.reviewOffset) return false
      const buf = Buffer.alloc(size - this.reviewOffset)
      readSync(fd, buf, 0, buf.length, this.reviewOffset)
      chunk = buf.toString("utf8")
      const lastNl = chunk.lastIndexOf("\n")
      if (lastNl < 0) return false
      chunk = chunk.slice(0, lastNl + 1)
      this.reviewOffset += Buffer.byteLength(chunk)
    } finally {
      closeSync(fd)
    }
    const added: LogEntry[] = []
    for (const line of chunk.split("\n")) {
      if (!line.trim()) continue
      try {
        added.push(JSON.parse(line) as LogEntry)
      } catch {
        // skip corrupt line
      }
    }
    if (!added.length) return false
    this.entries.push(...added)
    const ins = this.db.prepare("INSERT OR IGNORE INTO reviews (id, key, rating, ts, ms, src) VALUES (?, ?, ?, ?, ?, ?)")
    const und = this.db.prepare("UPDATE reviews SET undone = 1 WHERE id = ?")
    this.db.exec("BEGIN")
    for (const e of added) {
      if (isUndo(e)) und.run(e.undo)
      else ins.run(e.id, e.key, e.rating, e.ts, e.ms ?? null, e.src ?? null)
    }
    this.db.exec("COMMIT")
    const sorted = added.every((e, i) => !isUndo(e) && e.ts >= (i ? added[i - 1].ts : this.lastTs))
    if (sorted && this.entries.length > added.length) for (const e of added as Review[]) applyReview(this.states, e, this.optsFor(e.key))
    else this.states = replay(this.entries, (k) => this.optsFor(k))
    this.lastTs = added[added.length - 1].ts
    return true
  }

  private optsFor(key: string): ScheduleOpts {
    const card = this.cardByKey(key)
    const course = card?.course ? this.courses.find((c) => c.id === card.course) : undefined
    return { retention: course?.retention ?? 0.9, exam: course?.exam ? examStart(course.exam) : undefined, examMode: course?.examMode }
  }

  files(): FileInfo[] {
    return this.db.prepare("SELECT path, kind, title, mtime, size, hash FROM files ORDER BY path").all() as unknown as FileInfo[]
  }

  read(rel: string): { content: string; hash: string } {
    const full = this.abs(rel)
    if (!existsSync(full)) throw new NotFoundError(`Not found: ${rel}`)
    const content = readFileSync(full, "utf8")
    return { content, hash: sha1(content) }
  }

  readRaw(rel: string): Buffer {
    const full = this.abs(rel)
    if (!existsSync(full)) throw new NotFoundError(`Not found: ${rel}`)
    return readFileSync(full)
  }

  private commit(rel: string, content: string): string {
    atomicWrite(this.abs(rel), content)
    const r = this.reindex(rel)
    this.emit("event", { type: "file", path: rel, hash: r.hash } satisfies VaultEvent)
    return r.hash ?? sha1(content)
  }

  write(rel: string, content: string, baseHash?: string | null): Promise<{ hash: string }> {
    return this.mutex.run(rel, () => {
      const full = this.abs(rel)
      const exists = existsSync(full)
      if (baseHash !== undefined) {
        const current = exists ? readFileSync(full, "utf8") : ""
        const hash = exists ? sha1(current) : null
        if (hash !== baseHash) throw new ConflictError(rel, current, hash ?? "")
      }
      return { hash: this.commit(rel, content) }
    })
  }

  create(rel: string, content: string): Promise<{ path: string; hash: string }> {
    const path = /\.[a-z0-9]+$/i.test(rel) ? rel : `${rel}.md`
    return this.write(path, content, null).then((r) => ({ path, hash: r.hash }))
  }

  edit(rel: string, fn: (source: string) => string): Promise<{ hash: string; content: string }> {
    return this.mutex.run(rel, () => {
      const full = this.abs(rel)
      const source = existsSync(full) ? readFileSync(full, "utf8") : ""
      const content = fn(source)
      if (content === source) return { hash: sha1(source), content }
      return { hash: this.commit(rel, content), content }
    })
  }

  append(rel: string, markdown: string): Promise<{ hash: string }> {
    return this.edit(rel, (src) => {
      const eol = lineEnding(src)
      const sep = !src ? "" : src.endsWith("\n") ? "" : eol
      return `${src}${sep}${markdown.replace(/\r?\n/g, eol).replace(/(\r?\n)?$/, eol)}`
    })
  }

  private appendEntry(entry: LogEntry): void {
    appendFileSync(this.reviewsFile, `${JSON.stringify(entry)}\n`)
    this.loadReviews()
  }

  locateBlock(blockId: string): { path: string; line: number } | undefined {
    return this.db.prepare("SELECT path, line FROM ids WHERE bid = ?").get(blockId) as { path: string; line: number } | undefined
  }

  async updateBlock(blockId: string, text: string): Promise<{ path: string; hash: string }> {
    const loc = this.locateBlock(blockId)
    if (!loc) throw new NotFoundError(`Block not found: ^${blockId}`)
    const r = await this.edit(loc.path, (src) => {
      const b = findBlockById(src, blockId)
      if (!b) throw new NotFoundError(`Block not found: ^${blockId}`)
      return replaceBlockText(src, b, text)
    })
    return { path: loc.path, hash: r.hash }
  }

  async updateFrontmatter(rel: string, patch: Record<string, string | number | boolean | null>): Promise<{ hash: string }> {
    return this.edit(rel, (src) => setFrontmatter(src, patch))
  }

  async ensureIds(rel: string, tempIds: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>()
    await this.edit(rel, (src) => {
      let out = src
      const blocks = parseBlocks(src)
      for (let i = blocks.length - 1; i >= 0; i--) {
        const b = blocks[i]
        const temp = `h-${hashString(`${rel}\n${src.slice(b.start, b.end)}`)}`
        if (!tempIds.includes(temp) || b.id) continue
        const id = newBlockId()
        this.assigned.set(temp, id)
        out = insertBlockId(out, b, id)
        map.set(temp, id)
      }
      return out
    })
    for (const t of tempIds) if (!map.has(t) && this.assigned.has(t)) map.set(t, this.assigned.get(t)!)
    return map
  }

  cards(): CardRow[] {
    if (!this.cardCache) {
      const rows = this.db.prepare("SELECT data FROM cards ORDER BY path").all() as { data: string }[]
      this.cardCache = rows.map((r) => {
        const c = JSON.parse(r.data) as Card
        return { ...c, course: courseOf(c.path, this.courses)?.id }
      })
      this.cardCache.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
      this.cardMap = new Map(this.cardCache.map((c) => [c.key, c]))
    }
    return this.cardCache
  }

  cardByKey(key: string): CardRow | undefined {
    this.cards()
    const hit = this.cardMap!.get(key)
    if (hit || !key.startsWith("h-")) return hit
    const [temp, variant] = key.split(":")
    const id = this.assigned.get(temp)
    return id ? this.cardMap!.get(`${id}:${variant}`) : undefined
  }

  state(key: string): CardState | undefined {
    return this.states.get(key)
  }

  private inCourse(c: CardRow, course?: string): boolean {
    if (course === undefined) return true
    return c.course === course || (!!c.course && c.course.startsWith(`${course}/`))
  }

  toDue(c: CardRow, now = this.now()): DueCard {
    const s = this.states.get(c.key)
    const p = preview(s?.card, now, this.optsFor(c.key))
    return {
      ...c,
      state: s?.card.state ?? State.New,
      due: s?.card.due.toISOString(),
      reps: s?.card.reps ?? 0,
      intervals: { 1: p[1].toISOString(), 2: p[2].toISOString(), 3: p[3].toISOString(), 4: p[4].toISOString() },
    }
  }

  due(opts: { course?: string; limit?: number; now?: Date } = {}): DueCard[] {
    const now = opts.now ?? this.now()
    const end = endOfDay(now).getTime()
    const all = this.cards()
    const cards = all.filter((c) => this.inCourse(c, opts.course))
    const overdue: CardRow[] = []
    const later: CardRow[] = []
    const fresh = new Map<string, CardRow[]>()
    for (const c of cards) {
      const s = this.states.get(c.key)
      if (!s) {
        const k = c.course ?? ""
        fresh.set(k, [...(fresh.get(k) ?? []), c])
      } else if (s.card.state !== State.New) {
        const t = s.card.due.getTime()
        if (t <= now.getTime()) overdue.push(c)
        else if (t < end) later.push(c)
      }
    }
    const byDue = (a: CardRow, b: CardRow) => this.states.get(a.key)!.card.due.getTime() - this.states.get(b.key)!.card.due.getTime()
    overdue.sort(byDue)
    later.sort(byDue)
    const news: CardRow[] = []
    for (const [course, list] of fresh) {
      const c = this.courses.find((x) => x.id === course)
      const allowed = newPerDay(c, list.length, now) - newIntroducedToday(all, this.states, now, course || undefined)
      news.push(...list.slice(0, Math.max(0, allowed)))
    }
    return [...overdue, ...news, ...later].slice(0, opts.limit ?? 500).map((c) => this.toDue(c, now))
  }

  async grade(key: string, rating: Grade4, opts: { ms?: number; src?: string; now?: Date } = {}): Promise<DueCard> {
    let card = this.cardByKey(key)
    if (!card) throw new NotFoundError(`Card not found: ${key}`)
    key = card.key
    if (!card.blockId) {
      const ids = await this.ensureIds(card.path, [card.tempId])
      const id = ids.get(card.tempId)
      if (!id) throw new ConflictError(card.path, "", "")
      key = `${id}:${card.variant}`
      card = this.cardByKey(key)
      if (!card) throw new NotFoundError(`Card not found: ${key}`)
    }
    const now = opts.now ?? this.now()
    const review: Review = { id: newId(), key, rating, ts: now.toISOString(), ms: opts.ms, src: opts.src }
    this.appendEntry(review)
    this.emit("event", { type: "reviews" } satisfies VaultEvent)
    return this.toDue(card, now)
  }

  undo(): { key: string } | undefined {
    const undone = new Set(this.entries.filter(isUndo).map((e) => e.undo))
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i]
      if (isUndo(e) || undone.has(e.id)) continue
      this.appendEntry({ id: newId("u"), undo: e.id, ts: this.now().toISOString() })
      this.emit("event", { type: "reviews" } satisfies VaultEvent)
      return { key: e.key }
    }
    return undefined
  }

  reviewEntries(): readonly LogEntry[] {
    return this.entries
  }

  stats(course?: string, now = this.now()): Stats {
    const cards = this.cards().filter((c) => this.inCourse(c, course))
    const courses = course === undefined ? this.courses : this.courses.filter((c) => c.id === course)
    return computeStats(cards, this.states, courses, now)
  }

  plan(now = this.now(), horizon = 14) {
    return studyPlan(this.cards(), this.states, this.courses, now, horizon)
  }

  search(q: string, limit = 30): SearchHit[] {
    const terms = q
      .split(/[^\p{L}\p{N}_]+/u)
      .filter(Boolean)
      .map((t) => `"${t.replace(/"/g, "")}"*`)
    if (!terms.length) return []
    const rows = this.db
      .prepare(
        `SELECT path, title, line, bid, snippet(fts, 1, '[[[', ']]]', '…', 14) AS snippet, bm25(fts, 4.0, 1.0) AS rank
         FROM fts WHERE fts MATCH ? ORDER BY rank LIMIT ?`,
      )
      .all(terms.join(" "), limit) as { path: string; title: string; line: number; bid: string | null; snippet: string }[]
    return rows.map((r) => ({ path: r.path, title: r.title, line: Number(r.line), blockId: r.bid ?? undefined, snippet: r.snippet }))
  }

  resolve(target: string, from?: string): string | undefined {
    const t = normTarget(target)
    if (!t) return from
    const files = (this.db.prepare("SELECT path FROM files").all() as { path: string }[]).map((f) => f.path)
    const direct = files.find((p) => normTarget(p) === t)
    if (direct) return direct
    const name = t.split("/").pop()!
    const dir = from?.includes("/") ? from.slice(0, from.lastIndexOf("/") + 1) : ""
    const hits = files.filter((p) => normTarget(basename(p)) === name && (!t.includes("/") || normTarget(p).endsWith(t)))
    hits.sort((a, b) => Number(!a.startsWith(dir)) - Number(!b.startsWith(dir)) || a.length - b.length)
    return hits[0]
  }

  backlinks(rel: string): Backlink[] {
    const name = normTarget(basename(rel))
    const rows = this.db
      .prepare(`SELECT l.path, l.line, l.target, f.title FROM links l JOIN files f ON f.path = l.path WHERE l.path != ? ORDER BY l.path, l.line`)
      .all(rel) as { path: string; line: number; target: string; title: string }[]
    const cache = new Map<string, string[]>()
    return rows
      .filter((r) => r.target.split("/").pop() === name && this.resolve(r.target, r.path) === rel)
      .map((r) => {
        if (!cache.has(r.path)) cache.set(r.path, readFileSync(join(this.root, r.path), "utf8").split(/\r?\n/))
        return { path: r.path, title: r.title, line: Number(r.line), text: (cache.get(r.path)![Number(r.line)] ?? "").trim() }
      })
  }

  tags(): { tag: string; count: number }[] {
    const counts = new Map<string, number>()
    for (const r of this.db.prepare("SELECT tags FROM files WHERE tags IS NOT NULL").all() as { tags: string }[]) {
      for (const t of JSON.parse(r.tags) as string[]) counts.set(t, (counts.get(t) ?? 0) + 1)
    }
    return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count)
  }
}

export function normTarget(t: string): string {
  return t
    .split("#")[0]
    .replace(/\.md$/i, "")
    .replace(/^\.?\//, "")
    .toLowerCase()
}

export function setFrontmatter(src: string, patch: Record<string, string | number | boolean | null>): string {
  const eol = lineEnding(src)
  const lines = src.split(/\r?\n/)
  let end = -1
  if (lines[0] === "---") end = lines.findIndex((l, i) => i > 0 && (l === "---" || l === "..."))
  const fmt = (k: string, v: string | number | boolean) => `${k}: ${typeof v === "string" && /[:#\n]|^\s|\s$/.test(v) ? JSON.stringify(v) : v}`
  if (end < 0) {
    const body = Object.entries(patch)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => fmt(k, v!))
    return ["---", ...body, "---", ""].join(eol) + src
  }
  const head = lines.slice(1, end)
  for (const [k, v] of Object.entries(patch)) {
    const i = head.findIndex((l) => l.startsWith(`${k}:`))
    if (v === null) {
      if (i >= 0) head.splice(i, 1)
    } else if (i >= 0) head[i] = fmt(k, v)
    else head.push(fmt(k, v))
  }
  const rest = src.split(/\r?\n/).slice(end + 1)
  return ["---", ...head, "---", ...rest].join(eol)
}
