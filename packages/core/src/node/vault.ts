import { EventEmitter } from "node:events"
import { accessSync, appendFileSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, openSync, readSync, closeSync, fstatSync, truncateSync } from "node:fs"
import { basename as fileName, dirname, join, posix, relative, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { type ChokidarOptions, FSWatcher } from "chokidar"
import { type Card, cardsFromNote } from "../cards"
import { type Course, courseFromNote, courseOf, isCourseFile, scheduleOpts } from "../course"
import { assignIds, decodeNote, findBlockById, insertBlockId, lineEnding, newBlockId, replaceBlockText } from "../edit"
import { UNSPACED, basename, parseBlocks, parseNote, relink, shortened } from "../markdown"
import {
  type CardState,
  type Grade4,
  type LogEntry,
  DATA_DIRS,
  REVIEW_LOG,
  type Review,
  type ScheduleOpts,
  State,
  applyReview,
  conflictCopies,
  isReviewLog,
  isUndo,
  lastReview,
  newId,
  parseLog,
  preview,
  replay,
  reviewTime,
  undoneIds,
} from "../schedule"
import { type Stats, computeStats, daysUntil, dueQueue, inCourse, studyPlan } from "../stats"
import type { Backlink, CardRow, DueCard, FileInfo, SearchHit, VaultEvent } from "../types"
import { ConflictError, GradedError, REST, UnsettledError, atomicWrite, commonAccess, flushFolder, ifPresent, ifShared, insist, isFolderLike, makeFolder, makeFolderLike, moveFile, ownFile, patience, readResting, removeLeftover, sha1, vaultDir, writeNew } from "./fs"

export interface VaultOptions {
  watch?: boolean
  now?: () => Date
  /** Can refuse a write by throwing. `path` is where the content goes, for the review log only what is added to it. */
  allow?: (path: string, content: string | Uint8Array) => void
}

/** The save `n` of an open page, which counts them, so that one whose answer got lost is not made again. */
export interface SaveId {
  page: string
  n: number
}

const SCHEMA = 34
const isIgnored = (name: string) => name.startsWith(".") || name === "node_modules"
const noteKind = (p: string): FileInfo["kind"] => (/\.md$/i.test(p) ? "note" : /\.pdf$/i.test(p) ? "pdf" : "asset")
/** Where a file is once the file or folder `from` has moved to `to`. */
const placeAfter = (path: string, from: string, to: string) => (`${path}/`.startsWith(`${from}/`) ? to + path.slice(from.length) : path)
const PLACE_AFTER = "iif(substr(path || '/', 1, length($from) + 1) = $from || '/', $to || substr(path, length($from) + 1), path)"
/** From the outermost to the one that the file is in. */
const foldersOf = (path: string) => [...path.matchAll(/\//g)].map((m) => path.slice(0, m.index))
const folderOf = (p: string) => p.slice(0, p.lastIndexOf("/") + 1)
const asNote = (p: string) => (noteKind(p) === "note" ? p : `${p}.md`)

/** The own check of the text search is left out, as it takes several times as long as all others. */
const FIND_DAMAGE = `SELECT 1 FROM pragma_table_list t, pragma_integrity_check(t.name) c
  WHERE t.schema = 'main' AND t.type <> 'virtual' AND c.integrity_check <> 'ok'`
/** Damage inside of a text breaks no rule of SQLite. */
const FIND_UNREADABLE = `SELECT 1 FROM cards WHERE (data ->> 'key', data ->> 'path') IS NOT (key, path)
  UNION ALL SELECT 1 FROM files WHERE kind = 'note' AND (json_valid(fm) AND json_valid(tags)) IS NOT 1`
/** In a copy that a sync makes during a write, one table can be older than another. */
const FIND_MIXED = `SELECT 1 FROM (SELECT DISTINCT path FROM cards UNION ALL SELECT DISTINCT path FROM links UNION ALL SELECT DISTINCT path FROM ids)
    WHERE path NOT IN (SELECT path FROM files)
  UNION ALL SELECT 1 FROM (SELECT DISTINCT id >> 32 AS id FROM fts_docsize) WHERE id NOT IN (SELECT id FROM files)
  UNION ALL SELECT 1 FROM files WHERE kind = 'note' AND NOT EXISTS (SELECT 1 FROM fts_docsize WHERE id BETWEEN files.id << 32 AND (files.id + 1 << 32) - 1)`
const SQLITE_CORRUPT = 11
/** The others are SQLITE_ERROR, as for a missing table, SQLITE_CONSTRAINT and SQLITE_NOTADB. Only the lowest byte of a code is the kind of the error. */
const isDamage = (e: unknown) => [1, SQLITE_CORRUPT, 19, 26].includes((e as { errcode?: number }).errcode! & 0xff)
/** SQLITE_READONLY_DBMOVED: another file is in the place of the index. */
const isReplaced = (e: unknown) => (e as { errcode?: number }).errcode === 1032
/**
 * SQLITE_IOERR_DELETE_NOENT: the changes are in the index, only the journal was gone before the commit could delete it. After a sync
 * has replaced the index, SQLite takes the journal for one of the new file, so a program that reads this one deletes it.
 */
const isCommitted = (e: unknown) => (e as { errcode?: number }).errcode === 5898
const isBusy = (e: unknown) => ((e as { errcode?: number }).errcode! & 0xff) === 5

/** Takes the lock of a file once no other program has it, or gives up after a minute. SQLite would stop the whole process while it waits. */
async function whenFree(db: DatabaseSync): Promise<void> {
  const end = performance.now() + 60_000
  for (let wait = 1; ; wait = Math.min(20, wait * 2)) {
    try {
      return db.exec("BEGIN IMMEDIATE")
    } catch (e) {
      if (!isBusy(e) || performance.now() > end) throw e
    }
    await new Promise((r) => setTimeout(r, wait))
  }
}

/** Undefined if nothing is there, `hidden` if a folder above is private. */
function inode(path: string, hidden?: number): number | undefined {
  try {
    return ifPresent(() => lstatSync(path))?.ino
  } catch {
    return hidden
  }
}

/** Puts a note before copies like "Note 2" or "Note (conflicted copy)", also if they are of its folder. */
const comparePaths = (a: string, b: string) => {
  const [x, y] = [a, b].map((path) => path.replace(/\.md$/i, "").replaceAll("/", "\t"))
  return x.localeCompare(y) || a.localeCompare(b)
}

export class NotFoundError extends Error {}

/** A note whose links are changed for a rename. */
interface Relinked {
  before: string
  after: string
  /** What the new links have to become again if the rename fails. */
  back: Map<string, { name: string; anchor: string }>
}

/** Where a link leads. */
export interface Lead {
  path: string
  /** What follows the name of the file, with its `#`. */
  anchor: string
}

/** Finds files that chokidar misses. Version 6 would not need this, but loses files for good when the system drops events. */
class Watcher extends FSWatcher {
  /** The inodes of the watched folders. */
  private inodes = new Map<string, number | undefined>()
  private check?: NodeJS.Timeout

  constructor(
    private readonly root: string,
    opts: ChokidarOptions,
  ) {
    super(opts)
    this.on("raw", (event, name, details) => this.onRaw(event, name, (details as { watchedPath?: string }).watchedPath))
    this.add(root)
  }

  override close(): Promise<void> {
    clearTimeout(this.check)
    return super.close()
  }

  /** A folder that changes while it is listed is listed again, but chokidar forgets that after a second. */
  override _throttle(...[action, path, timeout]: Parameters<FSWatcher["_throttle"]>) {
    const throttler = super._throttle(action, path, timeout)
    if (throttler && action === "readdir") clearTimeout(throttler.timeoutObject)
    return throttler
  }

  /** A listing that fails has no end either. */
  override _readdirp(...[folder, opts]: Parameters<FSWatcher["_readdirp"]>) {
    return super._readdirp(folder, opts)?.once("error", () => this._throttled.get("readdir")?.delete(folder))
  }

  /** Comes right after a file or folder is watched. Folders were listed before that, so what was added in between is still unknown. */
  override _addPathCloser(path: string, closer: () => void) {
    super._addPathCloser(path, closer)
    if (!this._watched.has(path)) return
    this.inodes.set(path, inode(path))
    this.list(path)
    if (process.platform === "darwin") this.checkLater()
  }

  private list(folder: string): void {
    void this._nodeFsHandler._handleRead(folder, false, this._getWatchHelpers(folder), undefined, folder, 0, undefined as never)
  }

  /** The system watches a folder and not its path, so chokidar misses what changes in another one that took its place. */
  private onRaw(event: string, name: string, folder?: string): void {
    // A folder that was deleted or moved reports its own name. Without events of the system, when chokidar polls, there is no folder.
    if (!folder || folder === this.root || name !== fileName(folder) || !this._watched.has(folder)) return
    if (event === "rename") this.replace(folder)
    this.checkLater()
  }

  /**
   * If a folder was new or changed shortly before, macOS reports only a change, as it does for new permissions. It also
   * loses events while watches begin and end, so all folders are compared and listed, and only once nothing more comes in.
   */
  private checkLater(): void {
    clearTimeout(this.check)
    this.check = setTimeout(() => {
      let found = false
      for (const [folder, old] of [...this.inodes]) {
        if (folder === this.root || inode(folder, old) === old) continue
        // Folders inside one that is gone went with it.
        this.inodes.delete(folder)
        if (!this._watched.has(folder)) continue
        this.replace(folder)
        found = true
      }
      if (found) this.checkLater()
      else if (process.platform === "darwin") for (const folder of this.inodes.keys()) if (this._watched.has(folder)) this.list(folder)
    }, 200)
  }

  private replace(folder: string): void {
    // Otherwise a folder that was already removed a moment ago would stay.
    this._throttled.delete("remove")
    this._remove(dirname(folder), fileName(folder))
    this.list(dirname(folder))
  }
}

export class Vault extends EventEmitter {
  readonly dir: string
  private db!: DatabaseSync
  /** These two never have any content, so a sync has no reason to replace them. Only their locks are used. */
  private turn: DatabaseSync
  private lock: DatabaseSync
  /** Settles once every write so far is done. */
  private writes: Promise<unknown> = Promise.resolve()
  private watcher?: FSWatcher
  /** The version of each file that this vault knows. The index may be ahead, as other programs update it too. */
  private seen = new Map<string, string>()
  /** The hashes of the notes that this vault has written and the index does not have yet. */
  private written = new Map<string, string>()
  private entries: LogEntry[] = []
  private states = new Map<string, CardState>()
  private reviewOffset = 0
  private reviewTail = Buffer.alloc(0)
  private lastReviewAt = 0
  /** What an error kept from the disk. The log can have it all the same, and then another flush would not write it. */
  private unsaved: LogEntry[] = []
  private copiesRead = "[]"
  private cardCache?: CardRow[]
  private cardMap?: Map<string, CardRow>
  private assigned = new Map<string, string>()
  courses: Course[] = []
  readonly now: () => Date
  private readonly allow: NonNullable<VaultOptions["allow"]>

  private constructor(
    readonly root: string,
    opts: VaultOptions,
  ) {
    super()
    this.now = opts.now ?? (() => new Date())
    this.allow = opts.allow ?? (() => {})
    this.dir = vaultDir(root)
    this.makeDir()
    this.turn = this.openLock("turn.db")
    this.lock = this.openLock("lock.db")
  }

  /** Something like `git clean` can delete it at any time. Fails if the vault itself is gone. */
  private makeDir(): void {
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: existsSync(this.root) })
  }

  private openLock(name: string): DatabaseSync {
    const path = join(this.dir, name)
    // Any content is damage, unless a link leads to another file or the file has another name. Without the file, programs that have it open would no longer share the lock.
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat?.isFile() && stat.size && stat.nlink < 2) truncateSync(path)
    const db = new DatabaseSync(path)
    // SQLite would give the lock of a read-only file to several programs at once.
    accessSync(path, constants.W_OK)
    db.exec("PRAGMA journal_mode = MEMORY")
    return db
  }

  static async open(root: string, opts: VaultOptions = {}): Promise<Vault> {
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`Vault not found: ${root}`)
    const v = new Vault(root, opts)
    try {
      // If this came last, changes between the reading and the watching would be missed.
      if (opts.watch) await v.startWatching()
      await v.locked(() => {
        v.openIndex()
        v.loadCourses()
        v.loadReviews()
      })
    } catch (e) {
      // A watcher keeps the program running.
      await v.close()
      throw e
    }
    return v
  }

  /** Without the lock, a damaged index could be replaced by another program right before it is deleted here. */
  private openIndex(rebuild = true): void {
    this.makeDir()
    const path = ownFile(this.dir, "index.db")
    try {
      this.readIndex(path)
    } catch (e) {
      if (isReplaced(e)) return this.openIndex(rebuild)
      if (!rebuild || !isDamage(e)) throw e
      this.deleteIndex()
      this.openIndex(false)
    }
  }

  private deleteIndex(): void {
    const path = ownFile(this.dir, "index.db")
    for (const end of ["-wal", "-shm", ""]) rmSync(path + end, { force: true })
  }

  /** Takes the place of one whose text search is damaged. That is not checked when a vault opens, so it only shows in use. */
  private renewIndex(): void {
    // A read has no lock yet, and fails while another program writes instead of waiting for it.
    const isLocked = this.lock.isTransaction
    if (!isLocked) this.lock.exec("BEGIN IMMEDIATE")
    try {
      const { seen } = this
      let replaced = false
      try {
        this.transaction(() => {})
      } catch (e) {
        replaced = isReplaced(e)
      }
      // Another program may have made a new one already.
      if (!replaced) this.deleteIndex()
      this.openIndex()
      this.seen = seen
    } finally {
      if (!isLocked) this.lock.exec("ROLLBACK")
    }
  }

  private repaired<T>(run: () => T): T {
    try {
      return run()
    } catch (e) {
      if (!isDamage(e)) throw e
      this.renewIndex()
      return run()
    }
  }

  private readIndex(path: string): void {
    const before = this.db
    const db = (this.db = new DatabaseSync(path))
    try {
      // Waiting for the disk would take longer than writing the note. Others could not read once changes spill to the disk before the commit.
      db.exec("PRAGMA busy_timeout = 60000; PRAGMA synchronous = OFF; PRAGMA cache_spill = OFF")
      this.expectNone(FIND_DAMAGE)
      try {
        // The files of the other mode, WAL, would be taken for those of an index that a sync puts here.
        db.exec("PRAGMA journal_mode = DELETE")
      } catch {
        // Fails without waiting when another program uses the index in the other mode, which works as well.
      }
      this.transaction(() => {
        this.createTables()
        this.expectNone(FIND_UNREADABLE)
        this.expectNone(FIND_MIXED)
        this.readChanges()
      })
    } catch (e) {
      db.close()
      this.db = before
      throw e
    }
    before?.close()
  }

  private expectNone(damage: string): void {
    if (this.db.prepare(damage).get()) throw Object.assign(new Error("The index is damaged"), { errcode: SQLITE_CORRUPT })
  }

  private createTables(): void {
    // Unlike the others, this one cannot be read from the notes again, so another version keeps it.
    this.db.exec("CREATE TABLE IF NOT EXISTS saves (page TEXT PRIMARY KEY, n INTEGER)")
    const version = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version
    if (version === SCHEMA) return
    // Deleting the file instead would take it from another program that has it open.
    for (const table of ["files", "ids", "links", "cards", "fts", "reviews"]) this.db.exec(`DROP TABLE IF EXISTS ${table}`)
    this.db.exec(`
      CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT UNIQUE, kind TEXT, title TEXT, mtime REAL, size INTEGER, hash TEXT, fm TEXT, tags TEXT, own INTEGER);
      CREATE TABLE ids (bid TEXT, path TEXT, line INTEGER);
      CREATE INDEX ids_bid ON ids(bid);
      CREATE INDEX ids_path ON ids(path);
      CREATE TABLE links (path TEXT, target TEXT, line INTEGER, embed INTEGER, markdown INTEGER);
      CREATE INDEX links_target ON links(target);
      CREATE INDEX links_path ON links(path);
      CREATE TABLE cards (key TEXT, path TEXT, data TEXT);
      CREATE INDEX cards_path ON cards(path);
      CREATE VIRTUAL TABLE fts USING fts5(title, context, text, bid UNINDEXED, tokenize = "unicode61 remove_diacritics 2");
      PRAGMA user_version = ${SCHEMA};
    `)
  }

  abs(rel: string): string {
    // Bad zip files leave names with a backslash outside of Windows. There it separates folders only if no file or folder of the path has it in its name.
    const isName = sep === "/" && [...foldersOf(rel), rel].some((path) => path.includes("\\") && existsSync(join(this.root, path)))
    const clean = (isName ? rel : rel.replace(/\\/g, "/")).replace(/^\/+/, "")
    const full = join(this.root, clean)
    const inside = relative(this.root, full)
    if (!inside || inside.startsWith("..") || clean.includes("\0") || clean.split("/").some((p) => p !== "." && isIgnored(p))) {
      throw new Error(`Invalid path: ${rel}`)
    }
    return full
  }

  /** The path as in the index, where a `\` is always part of a name. From here on it is joined with the root, as `abs` could take it for a folder. */
  canonical(rel: string): string {
    return this.onDisk(this.clean(rel))
  }

  private clean(rel: string): string {
    return relative(this.root, this.abs(rel)).split(sep).join("/")
  }

  /** The path with the names that its folders list. On macOS and Windows `bio/cell.md` also opens `Bio/Cell.md`. */
  private onDisk(rel: string): string {
    let there = rel
    while (there && !existsSync(join(this.root, there))) there = there.slice(0, Math.max(0, there.lastIndexOf("/")))
    if (realpathSync.native(join(this.root, there)) === join(realpathSync.native(this.root), there)) return rel
    let path = ""
    for (const name of there.split("/")) {
      const names = readdirSync(join(this.root, path))
      path += `${names.includes(name) ? name : (names.find((n) => pathKey(n) === pathKey(name)) ?? name)}/`
    }
    return path.slice(0, -1) + rel.slice(there.length)
  }

  /** Private folders of other users are left out, or an error with `ifPresent`. `elsewhere` gets the links and the notes that iCloud keeps off this device. */
  private walk(dir = this.root, attempt = ifShared, out: string[] = [], elsewhere: string[] = []): string[] {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name)
      const isOffloaded = /^\..+\.md\.icloud$/i.test(e.name)
      if (isIgnored(e.name) && !isOffloaded) {
        if (e.isFile()) removeLeftover(full)
        continue
      }
      if (e.isDirectory()) attempt(() => this.walk(full, attempt, out, elsewhere))
      else if (isOffloaded || e.isSymbolicLink()) elsewhere.push(relative(this.root, full).split(sep).join("/"))
      else if (e.isFile()) out.push(relative(this.root, full).split(sep).join("/"))
    }
    return out
  }

  /** The notes on the disk that are not in the index, what may not be read, and links. A card that the index does not have can still be there. */
  leftOut(): string[] {
    const known = new Set(this.files().map((f) => f.path))
    const closed: string[] = []
    const orClosed = <T>(read: () => T): T | undefined => {
      try {
        return ifPresent(read)
      } catch (e) {
        closed.push(relative(this.root, (e as NodeJS.ErrnoException).path!).split(sep).join("/"))
      }
    }
    const elsewhere: string[] = []
    const notes = this.walk(this.root, orClosed, [], elsewhere).filter((rel) => noteKind(rel) === "note" && !known.has(rel))
    // Node lists files whose names are not valid UTF-8, but does not find them.
    const found = notes.filter((rel) => orClosed(() => statSync(join(this.root, rel))))
    return [...closed, ...elsewhere, ...found]
  }

  /** Waits for notes that another program is writing, but not longer than a second. */
  async sync(): Promise<void> {
    for (let tries = 5; ; tries--) {
      const busy = new Set<string>()
      await this.locked(() => {
        this.repaired(() => this.tx(() => this.readChanges(busy)))
        this.loadCourses()
      })
      if (!busy.size || !tries) return
      await new Promise((r) => setTimeout(r, REST))
    }
  }

  /** `busy` gets the notes that another program is writing. The index keeps what it has of them if a part is missing, or their cards would be gone meanwhile. */
  private readChanges(busy?: Set<string>): void {
    const seen = new Set<string>()
    const known = new Map(
      (this.db.prepare("SELECT path, mtime, size FROM files").all() as { path: string; mtime: number; size: number }[]).map((r) => [r.path, r]),
    )
    for (const rel of this.walk()) {
      const st = ifShared(() => statSync(join(this.root, rel)))
      // Node also cannot open files whose names are not valid UTF-8.
      if (!st) continue
      seen.add(rel)
      const k = known.get(rel)
      if (k && k.mtime === st.mtimeMs && k.size === st.size) continue
      this.indexFile(rel, st.mtimeMs, st.size, busy)
    }
    for (const rel of known.keys()) if (!seen.has(rel)) this.removeFile(rel)
    this.seen = new Map(this.files().map((f) => [f.path, f.hash ?? `${f.mtime}:${f.size}`]))
  }

  /**
   * Keeps other programs from writing while `fn` runs, after all earlier writes of this one. Only one program at a time waits
   * for that, or one that writes without a break would leave no gap for it. Reads go on meanwhile, so `fn` has to look again
   * at everything that it relies on. It runs again if it meets a note that a program without the lock is writing.
   */
  private locked<T>(fn: () => T): Promise<T> {
    const done = this.writes.then(async () => {
      await whenFree(this.turn)
      try {
        await whenFree(this.lock)
      } finally {
        this.turn.exec("ROLLBACK")
      }
      try {
        for (const waitAfter = patience(); ; ) {
          let wait: number
          try {
            return fn()
          } catch (e) {
            wait = waitAfter(e)
          }
          await new Promise((r) => setTimeout(r, wait))
        }
      } finally {
        this.lock.exec("ROLLBACK")
      }
    })
    this.writes = done.catch(() => {})
    return done
  }

  /** Needs the lock, like everything that changes the index. */
  private tx<T>(fn: () => T): T {
    for (;;) {
      let started = false
      try {
        return this.transaction(() => {
          started = true
          return fn()
        })
      } catch (e) {
        // `openIndex` makes a new one if this one is too damaged to start.
        if (!isReplaced(e) && (started || !isDamage(e))) throw e
        // What other programs changed is still to be reported.
        const { seen } = this
        this.openIndex()
        this.seen = seen
      }
    }
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      // Changes nothing, but SQLite looks at the first change whether the index was replaced, and `fn` must not run twice.
      this.db.exec("PRAGMA application_id = 0")
      const result = fn()
      try {
        this.db.exec("COMMIT")
      } catch (e) {
        if (!isCommitted(e)) throw e
      }
      return result
    } catch (e) {
      try {
        this.db.exec("ROLLBACK")
      } catch {
        // SQLite has already done it after some errors.
      }
      throw e
    }
  }

  private removeFile(rel: string): void {
    const file = this.db.prepare("SELECT id FROM files WHERE path = ?").get(rel) as { id: number } | undefined
    if (!file) return
    // Finding the rows by path would read the text of every note.
    this.db.prepare("DELETE FROM fts WHERE rowid BETWEEN $id << 32 AND ($id + 1 << 32) - 1").run({ id: file.id })
    for (const t of ["files", "ids", "links", "cards"]) this.db.prepare(`DELETE FROM ${t} WHERE path = ?`).run(rel)
  }

  /** Whether Fermate has written this version, which is whole at once then. Programs that share the index know that of each other. */
  private isOwn(rel: string, mtime: number, hash: string): boolean {
    return this.written.get(rel) === hash || !!this.db.prepare("SELECT 1 FROM files WHERE path = ? AND own AND mtime = ? AND hash = ?").get(rel, mtime, hash)
  }

  /** Returns the hash of a note. `busy` is as in `readChanges`. */
  private indexFile(rel: string, mtime: number, size: number, busy?: Set<string>): string | undefined {
    const kind = noteKind(rel)
    if (kind !== "note") {
      this.removeFile(rel)
      this.db.prepare("INSERT INTO files VALUES (NULL, ?, ?, ?, ?, ?, NULL, NULL, NULL, 0)").run(rel, kind, rel.split("/").pop()!.normalize("NFC"), mtime, size)
      return
    }
    const file = ifShared(() => readResting(join(this.root, rel)))
    if (!file) {
      this.removeFile(rel)
      return
    }
    const text = file.data.toString()
    const hash = sha1(text)
    const own = this.isOwn(rel, file.mtime, hash)
    const isBusy = busy && file.wait > 0 && !own
    if (isBusy) busy.add(rel)
    // An index from another device often has other times for the same notes.
    if (this.db.prepare("UPDATE files SET mtime = ?, size = ?, own = ? WHERE path = ? AND hash = ?").run(mtime, size, Number(own), rel, hash).changes) return hash
    const note = parseNote(rel, text)
    const cards = cardsFromNote(rel, note)
    if (isBusy) {
      const known = this.db.prepare("SELECT hash, size FROM files WHERE path = ?").get(rel) as { hash: string; size: number } | undefined
      const parts = new Set([...cards.map((c) => c.key), ...note.links.map((l) => l.target)])
      const before = this.db.prepare("SELECT key AS part FROM cards WHERE path = ? UNION ALL SELECT target FROM links WHERE path = ?").all(rel, rel) as { part: string }[]
      if (known && (file.data.length < known.size || before.some(({ part }) => !parts.has(part)))) return known.hash
    }
    this.removeFile(rel)
    const row = this.db
      .prepare("INSERT INTO files VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(rel, kind, note.title, mtime, size, hash, JSON.stringify(note.frontmatter), JSON.stringify(note.tags), Number(own))
    const ids = this.db.prepare("INSERT INTO ids VALUES (?, ?, ?)")
    const fts = this.db.prepare("INSERT INTO fts(rowid, title, context, text, bid) VALUES (? << 32 | ?, ?, ?, ?, ?)")
    const names = [...new Set([note.title, basename(rel), ...aliasesOf(note.frontmatter)])].join("\n")
    const [title, context] = [forSearch(names), forSearch(shortened(names, 500))]
    let isFirst = true
    const addText = (line: number, body: string, id?: string) => {
      fts.run(row.lastInsertRowid, line, isFirst ? title : "", isFirst ? "" : context, forSearch(body), id ?? null)
      isFirst = false
    }
    for (const b of note.blocks) {
      if (b.id) ids.run(b.id, rel, b.line)
      const body = b.kind === "code" || b.kind === "math" ? text.slice(b.start, b.end) : b.text
      if (body.trim() && !ONLY_ID.test(body)) addText(b.line, body, b.id)
    }
    if (isFirst) addText(0, "")
    const link = this.db.prepare("INSERT INTO links VALUES (?, ?, ?, ?, ?)")
    for (const l of note.links) link.run(rel, l.target, l.line, l.embed ? 1 : 0, l.isMarkdown ? 1 : 0)
    const card = this.db.prepare("INSERT INTO cards VALUES (?, ?, ?)")
    for (const c of cards) card.run(c.key, rel, JSON.stringify(c))
    return hash
  }

  private loadCourses(): void {
    // The note is already written, so an error would be wrong.
    const find = () => this.db.prepare("SELECT path, title, fm FROM files WHERE path = 'course.md' OR path LIKE '%/course.md' ORDER BY path").all()
    const rows = this.repaired(find) as { path: string; title: string; fm: string }[]
    this.courses = rows.filter((r) => isCourseFile(r.path)).map((r) => courseFromNote(r.path, JSON.parse(r.fm), r.title))
    this.courses.sort((a, b) => a.title.localeCompare(b.title))
    this.cardCache = undefined
    if (this.entries.length) this.states = this.repaired(() => replay(this.entries, (k) => this.optsFor(k)))
  }

  /** Runs `write`, which changes files and returns their paths, and updates the index. `busy` is as in `readChanges`. */
  private reindexAll(write: () => string[], onlyReads = false, busy = new Set<string>()): { path: string; hash?: string; changed: boolean; deleted: boolean }[] {
    let paths: string[] | undefined
    const read = () =>
      this.tx(() => {
        if (!paths) {
          const written = write()
          // After an error, what was written is found like a change of another program.
          if (!onlyReads) for (const folder of new Set(written.map((path) => dirname(join(this.root, path))))) flushFolder(folder)
          paths = written
        }
        return paths.map((path) => ({ path, version: this.updateIndex(path, busy) }))
      })
    let versions: ReturnType<typeof read>
    try {
      versions = read()
    } catch (e) {
      if (!isDamage(e)) throw e
      this.renewIndex()
      // `write` may have stopped halfway, so only the next try can succeed. Once it is done, an error would say that the files are not written.
      if (!paths) throw e
      versions = read()
    } finally {
      this.written.clear()
    }
    this.cardCache = undefined
    const files = versions.map(({ path, version }) => {
      const changed = this.seen.get(path) !== version
      if (version === undefined) this.seen.delete(path)
      else this.seen.set(path, version)
      return { path, hash: noteKind(path) === "note" ? version : undefined, changed, deleted: version === undefined }
    })
    if (files.some((f) => f.changed && isCourseFile(f.path))) this.loadCourses()
    return files
  }

  /** Like `reindexAll`, and reports what changed. */
  private reindexAndReport(write: () => string[], onlyReads = false, busy?: Set<string>): void {
    for (const { path, hash, changed, deleted } of this.reindexAll(write, onlyReads, busy)) if (changed) this.emit("event", { type: "file", path, hash, deleted } satisfies VaultEvent)
  }

  /** No other program changes files between the reads and writes of `write`, which returns their paths. */
  changeFiles(write: () => string[]): Promise<void> {
    return this.locked(() => this.reindexAndReport(write))
  }

  /** Whether this path or a folder of it is a link. What is behind one is not in the vault. */
  private isLinked(rel: string): boolean {
    return [...foldersOf(rel), rel].some((path) => ifPresent(() => lstatSync(join(this.root, path)))?.isSymbolicLink())
  }

  /** A link would lead a write out of the vault, and a file cannot hold another one. */
  expectFolders(rel: string): void {
    for (const folder of foldersOf(rel)) {
      if (ifPresent(() => lstatSync(join(this.root, folder)))?.isDirectory() === false) throw new Error(`Invalid path: ${rel}, because ${folder} is a link or a file`)
    }
  }

  private updateIndex(rel: string, busy: Set<string>): string | undefined {
    const full = join(this.root, rel)
    const st = ifShared(() => lstatSync(full))
    if (!st?.isFile() || this.isLinked(rel) || ifShared(() => this.onDisk(rel)) !== rel) {
      this.removeFile(rel)
      return undefined
    }
    if (noteKind(rel) === "note") return this.indexFile(rel, st.mtimeMs, st.size, busy)
    const prev = this.db.prepare("SELECT mtime, size FROM files WHERE path = ?").get(rel) as { mtime: number; size: number } | undefined
    if (prev?.mtime !== st.mtimeMs || prev.size !== st.size) this.indexFile(rel, st.mtimeMs, st.size)
    return `${st.mtimeMs}:${st.size}`
  }

  private async startWatching(): Promise<void> {
    // Only the vault itself may be a link.
    const root = realpathSync(this.root)
    this.watcher = new Watcher(root, {
      ignoreInitial: true,
      followSymlinks: false,
      ignored: (p: string) => {
        const rel = relative(root, p).split(sep).join("/")
        if (rel === "" || DATA_DIRS.some((dir) => dir === rel) || isReviewLog(rel)) return false
        return rel.split("/").some(isIgnored)
      },
    })
    const look = (rel: string) => {
      // A folder that a link replaces at once is one change, without any for its files.
      const paths = () => [rel, ...[...this.seen.keys()].filter((p) => p.startsWith(`${rel}/`))]
      const busy = new Set<string>()
      return this.locked(() => (isReviewLog(rel) ? this.noticeReviews() : this.reindexAndReport(paths, true, busy)))
        .then(() => busy.forEach(lookLater))
        .catch((e) => console.error(e))
    }
    /** When each change was reported. */
    const changes = new Map<string, number>()
    let first = 0
    let timer: NodeJS.Timeout | undefined
    // Programs write a file in parts, so this waits for a pause, but not longer than a second.
    const lookLater = (rel: string) => {
      const now = performance.now()
      if (!changes.size) first = now
      changes.set(rel, now)
      clearTimeout(timer)
      timer = setTimeout(lookAtAll, Math.min(REST, first + 1000 - now)).unref()
    }
    const lookAtAll = async () => {
      const [reported, now] = [[...changes], performance.now()]
      changes.clear()
      for (const [rel, time] of reported) {
        if (this.watcher!.closed) return
        await look(rel)
        // chokidar leaves out what follows a change within 50 ms.
        if (now - time < 50) lookLater(rel)
        // After a checkout there are many, and others want an answer in between.
        await new Promise((r) => setImmediate(r))
      }
    }
    const onFile = (p: string) => lookLater(relative(root, p).split(sep).join("/"))
    this.watcher.on("error", (e) => console.error(e))
    await new Promise<void>((res) => this.watcher!.once("ready", () => res()))
    // The index is opened next and has all earlier changes.
    this.watcher.on("add", onFile).on("change", onFile).on("unlink", onFile)
  }

  async close(): Promise<void> {
    await this.watcher?.close()
    // What is not done yet can go on with another write.
    for (let last: unknown; last !== this.writes; await new Promise((r) => setImmediate(r))) await (last = this.writes)
    this.db?.close()
    this.turn.close()
    this.lock.close()
  }

  private get reviewsFile(): string {
    return join(this.dir, REVIEW_LOG)
  }

  loadReviews(): boolean {
    // Later, an error would lose what was just read or say that nothing was written. Moved cards are scheduled again here, and if that saw the new entries, they would count twice.
    this.repaired(() => this.cards())
    const files = (ifPresent(() => readdirSync(this.dir, { withFileTypes: true })) ?? []).filter((e) => e.isFile())
    const copies = conflictCopies(files.map((e) => `${fileName(this.dir)}/${e.name}`)).flatMap((path) => {
      const stat = statSync(join(this.root, path), { throwIfNoEntry: false })
      return stat ? [{ path, stat }] : []
    })
    const copiesNow = JSON.stringify(copies.map(({ path, stat }) => [path, stat.mtimeMs, stat.size]))
    const fd = ifPresent(() => openSync(this.reviewsFile, "r"))
    const read = (from: number, to: number) => {
      if (fd === undefined) return Buffer.alloc(0)
      const buf = Buffer.alloc(Math.max(0, to - from))
      return buf.subarray(0, readSync(fd, buf, 0, buf.length, from))
    }
    let replaced: boolean
    let chunk: Buffer
    try {
      const size = fd === undefined ? 0 : fstatSync(fd).size
      // What follows a last line without an ending may change it.
      const continued = !this.hasLineEnding() && size > this.reviewOffset
      // A folder sync replaces the log, and the new one may differ in what was already read.
      replaced = continued || copiesNow !== this.copiesRead || !read(this.reviewOffset - this.reviewTail.length, this.reviewOffset).equals(this.reviewTail)
      if (replaced) {
        // Nothing changes when a copy cannot be read.
        this.entries = parseLog(...copies.map(({ path }) => ifPresent(() => readFileSync(join(this.root, path), "utf8")) ?? ""))
        this.copiesRead = copiesNow
        this.reviewOffset = 0
        this.reviewTail = Buffer.alloc(0)
        this.lastReviewAt = 0
      }
      chunk = read(this.reviewOffset, size)
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
    // The last line may not be complete yet.
    const lastLine = chunk.lastIndexOf("\n") + 1
    if (!parseLog(chunk.toString("utf8", lastLine)).length) chunk = chunk.subarray(0, lastLine)
    if (!chunk.length && !replaced) return false
    this.reviewOffset += chunk.length
    this.reviewTail = Buffer.from(Buffer.concat([this.reviewTail, chunk]).subarray(-256))
    const known = new Set(this.entries.filter((e) => !isUndo(e)).map((e) => e.id))
    const added = parseLog(chunk.toString("utf8")).filter((e) => isUndo(e) || !known.has(e.id))
    if (!added.length && !replaced) return false
    for (const e of added) this.entries.push(e)
    const undone = undoneIds(this.entries)
    let inOrder = !replaced
    for (const e of replaced ? this.entries : added) {
      if (isUndo(e) || undone.has(e.id) || Date.parse(e.ts) < this.lastReviewAt) inOrder = false
      if (!isUndo(e)) this.lastReviewAt = Math.max(this.lastReviewAt, Date.parse(e.ts))
    }
    if (inOrder) for (const e of added as Review[]) applyReview(this.states, e, this.optsFor(e.key))
    else this.states = replay(this.entries, (k) => this.optsFor(k))
    return true
  }

  private hasLineEnding(): boolean {
    return !this.reviewTail.length || this.reviewTail.at(-1) === 10
  }

  /** Loads what other programs logged and reports it, as the file event that follows finds nothing new. */
  private noticeReviews(): void {
    if (this.loadReviews()) this.emit("event", { type: "reviews" } satisfies VaultEvent)
  }

  private optsFor(key: string): ScheduleOpts {
    const card = this.cardByKey(key)
    return scheduleOpts(this.courses.find((c) => c.id === card?.course))
  }

  files(): FileInfo[] {
    return this.db.prepare("SELECT path, kind, title, mtime, size, hash, (SELECT count(*) FROM cards WHERE cards.path = files.path) AS cards FROM files ORDER BY path").all() as unknown as FileInfo[]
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

  /** The text of a note that is about to be changed. Throws while another program writes it. */
  private source(rel: string, full = join(this.root, rel), ahead?: number): string | undefined {
    const file = ifPresent(() => readResting(full, ahead))
    if (!file) return
    const text = file.data.toString()
    if (file.wait && !this.isOwn(rel, file.mtime, sha1(text))) throw new UnsettledError(rel, text, file.wait)
    return decodeNote(rel, file.data)
  }

  write(rel: string, content: string, baseHash?: string | null, save?: SaveId): Promise<{ hash: string }> {
    return this.locked(() => {
      rel = this.canonical(rel)
      this.reindexAll(() => {
        const arrived = !!save && !!this.db.prepare("SELECT 1 FROM saves WHERE page = ? AND n >= ?").get(save.page, save.n)
        const current = this.source(rel)
        const hash = current === undefined ? null : sha1(current)
        if (arrived || (baseHash !== undefined && hash !== baseHash)) throw new ConflictError(rel, current ?? "", hash ?? "", arrived)
        this.replace(rel, current, content)
        if (save) this.db.prepare("REPLACE INTO saves VALUES (?, ?)").run(save.page, save.n)
        return [rel]
      })
      const hash = sha1(content)
      this.emit("event", { type: "file", path: rel, hash } satisfies VaultEvent)
      return { hash }
    })
  }

  /** `find` looks for a free place when no other program can take it any more. */
  writeBinary(find: () => string, data: Uint8Array): Promise<void> {
    return this.locked(() => {
      let rel = ""
      this.reindexAll(() => {
        rel = this.canonical(find())
        this.expectFree(rel)
        this.replace(rel, undefined, data)
        return [rel]
      })
      this.emit("event", { type: "file", path: rel } satisfies VaultEvent)
    })
  }

  /** Obsidian and folder syncs do not know the lock and may write until the last moment. */
  private expectText(rel: string, text: string) {
    return (full: string, ahead: number) => {
      const current = this.source(rel, full, ahead)
      if (current !== text) throw new UnsettledError(rel, current, 0)
    }
  }

  /** Throws an `UnsettledError` if the text is no longer `before`, or if there is a file by now. */
  private replace(rel: string, before: string | undefined, after: string | Uint8Array): void {
    this.expectFolders(rel)
    this.allow(rel, after)
    const full = join(this.root, rel)
    // Fails where a link leads out of the vault or to a hidden file.
    if (ifPresent(() => lstatSync(full))?.isSymbolicLink()) this.canonical(relative(realpathSync(this.root), realpathSync(full)))
    if (before !== undefined) atomicWrite(full, after, this.expectText(rel, before))
    else if (!writeNew(full, after)) throw new UnsettledError(rel, undefined, 0)
    if (typeof after === "string") this.written.set(rel, sha1(after))
  }

  private expectFree(rel: string): void {
    if (existsSync(join(this.root, rel))) throw new Error(`Invalid path: ${rel} already exists`)
  }

  async create(rel: string, content: string): Promise<{ path: string; hash: string }> {
    const path = this.canonical(asNote(rel))
    return this.write(path, content, null).then((r) => ({ path, hash: r.hash }))
  }

  async edit(rel: string, fn: (source: string) => string): Promise<{ hash: string; content: string }> {
    const { hash, content } = await this.editAt(() => this.canonical(rel), fn)
    return { hash, content }
  }

  /** `find` runs under the lock, where no other program can be moving the note. `fn` runs again if the note changes before it is written. */
  private editAt(find: () => string, fn: (source: string) => string): Promise<{ path: string; hash: string; content: string }> {
    return this.locked(() => this.editLocked(find, fn))
  }

  private editLocked(find: () => string, fn: (source: string) => string): { path: string; hash: string; content: string } {
    let source = ""
    let content = ""
    const [{ path, changed }] = this.reindexAll(() => {
      const rel = find()
      const current = this.source(rel)
      source = current ?? ""
      content = fn(source)
      if (content !== source) this.replace(rel, current, content)
      return [rel]
    })
    const hash = sha1(content)
    if (changed || content !== source) this.emit("event", { type: "file", path, hash } satisfies VaultEvent)
    return { path, hash, content }
  }

  /** `start` comes before it in a note that is new. */
  append(rel: string, markdown: string, start = ""): Promise<{ hash: string }> {
    return this.edit(rel, (src) => {
      const eol = lineEnding(src)
      const sep = !src ? (existsSync(this.abs(rel)) ? "" : start) : src.endsWith("\n") ? "" : eol
      return `${src}${sep}${markdown.replace(/\r?\n/g, eol).replace(/(\r?\n)?$/, eol)}`
    })
  }

  private appendEntries(entries: LogEntry[]): void {
    this.loadReviews()
    const before = statSync(this.reviewsFile, { throwIfNoEntry: false })
    // A crash can leave half a line, which would take the first entry with it.
    const start = (before?.size ?? 0) > this.reviewOffset || !this.hasLineEnding() ? "\n" : ""
    const lines = start + entries.map((e) => `${JSON.stringify(e)}\n`).join("")
    this.allow(REVIEW_LOG, lines)
    const isNew = !before || this.unsaved.length > 0
    this.unsaved = entries
    this.makeDir()
    appendFileSync(this.reviewsFile, lines, { flush: true })
    if (isNew) for (const folder of [this.dir, this.root]) flushFolder(folder)
    this.unsaved = []
    this.loadReviews()
  }

  /** No other program adds a review between the look at the log and what `run` adds to it. */
  private withReviews<T>(run: (unsaved: LogEntry[]) => T): Promise<T> {
    return this.locked(() => {
      this.repaired(() => this.cards())
      this.noticeReviews()
      const { unsaved } = this
      if (unsaved.length) {
        const logged = new Set(this.entries.map((e) => e.id))
        const again = unsaved.filter((e) => logged.has(e.id))
        if (again.length) this.appendEntries(again)
      }
      return run(unsaved)
    })
  }

  locateBlock(blockId: string): { path: string; line: number } | undefined {
    const found = this.db.prepare("SELECT path, line FROM ids WHERE bid = ?").all(blockId) as { path: string; line: number }[]
    // The same note of several copies as in `cards`.
    return found.sort((a, b) => comparePaths(a.path, b.path) || a.line - b.line)[0]
  }

  async updateBlock(blockId: string, text: string): Promise<{ path: string; hash: string }> {
    const find = () => {
      const path = this.locateBlock(blockId)?.path
      return path !== undefined && findBlockById(this.source(path) ?? "", blockId) ? path : undefined
    }
    const findMoved = () => {
      // Another program has moved it. What else it changed is still to be reported.
      const { seen } = this
      const busy = new Set<string>()
      this.readChanges(busy)
      this.seen = seen
      const path = find()
      // It can be in a part that another program has not written yet.
      if (path === undefined) for (const note of busy) this.source(note)
      return path
    }
    const notFound = () => new NotFoundError(`Block not found: ^${blockId}`)
    const { path, hash } = await this.editAt(
      () => {
        const path = find() ?? findMoved()
        if (path === undefined) throw notFound()
        return path
      },
      (src) => {
        const b = findBlockById(src, blockId)
        if (!b) throw notFound()
        return replaceBlockText(src, b, text)
      },
    )
    return { path, hash }
  }

  async updateFrontmatter(rel: string, patch: Record<string, string | number | boolean | null>): Promise<{ hash: string }> {
    return this.edit(rel, (src) => setFrontmatter(src, patch))
  }

  ensureIds(rel: string, tempIds: string[]): Promise<Map<string, string>> {
    return this.locked(() => this.ensureIdsLocked(rel, tempIds))
  }

  private ensureIdsLocked(rel: string, tempIds: string[]): Map<string, string> {
    let map = new Map<string, string>()
    this.editLocked(() => this.canonical(rel), (src) => {
      let r: ReturnType<typeof assignIds>
      do r = assignIds(rel, src, tempIds)
      while ([...r.ids.values()].some((id) => this.locateBlock(id)))
      map = r.ids
      for (const [t, id] of r.ids) this.assigned.set(t, id)
      return r.source
    })
    for (const t of tempIds) if (!map.has(t) && this.assigned.has(t)) map.set(t, this.assigned.get(t)!)
    return map
  }

  async ensureBlockAt(rel: string, line: number): Promise<string> {
    let id = ""
    await this.edit(rel, (src) => {
      const b = parseBlocks(src).find((x) => (x.kind === "item" || x.kind === "paragraph" || x.kind === "heading") && line >= x.line && line < x.line + x.lineCount)
      if (!b) throw new NotFoundError(`No block at line ${line + 1} in ${rel}`)
      if (b.id) {
        id = b.id
        return src
      }
      do id = newBlockId()
      while (this.locateBlock(id))
      return insertBlockId(src, b, id)
    })
    return id
  }

  rename(from: string, to: string): Promise<{ path: string; updated: string[] }> {
    return this.locked(() => {
      from = this.canonical(from)
      const target = this.targetOf(from, noteKind(from) === "note" ? asNote(to) : to)
      return { path: target, updated: this.move(from, target, false).updated }
    })
  }

  renameFolder(from: string, to: string): Promise<{ moved: string[] }> {
    return this.locked(() => {
      from = this.canonical(from)
      to = this.targetOf(from, to)
      if (to.startsWith(`${from}/`)) throw new Error(`Invalid path: ${to} is inside of ${from}`)
      return { moved: this.move(from, to, true).moved }
    })
  }

  /** With the new spelling if it leads to `from` itself, as where only the case or the Unicode form of the name changes. */
  private targetOf(from: string, to: string): string {
    const target = this.canonical(to)
    return target === from ? folderOf(from) + fileName(this.clean(to)) : target
  }

  /** The file or folder moves in one step after the links are changed, so a rename that was killed can be repeated. */
  private move(from: string, target: string, isFolder: boolean): { moved: string[]; updated: string[] } {
    const [src, dest] = [join(this.root, from), join(this.root, target)]
    const placeOf = (path: string) => placeAfter(path, from, target)
    const expectFree = () => {
      if (target !== from && this.onDisk(target) === from) return
      if (this.isLinked(target)) throw new Error(`Invalid path: ${target} is behind a link`)
      // An empty folder is not shown anywhere, and another one can take its place.
      if (!isFolder || ifPresent(() => readdirSync(dest))?.length !== 0) this.expectFree(target)
    }
    let files = [from]
    const written: ({ note: string } & Relinked)[] = []
    this.reindexAndReport(() => {
      if (isFolder) files = this.files().map((f) => f.path).filter((path) => path.startsWith(`${from}/`))
      // Fails for a folder before any link is changed.
      else this.readRaw(from)
      if (!files.length || !existsSync(src)) throw new NotFoundError(`Not found: ${from}`)
      if (this.isLinked(from)) throw new Error(`Invalid path: ${from} is a link or behind one`)
      // What was only a file until now can become a note.
      for (const file of files) this.allow(placeOf(file), noteKind(file) === noteKind(placeOf(file)) ? "" : this.readRaw(file))
      expectFree()
      // The index reads them again after the move, which is too late for an error.
      if (isFolder) for (const path of this.walk(src, ifPresent)) if (noteKind(path) === "note") ifPresent(() => closeSync(openSync(join(this.root, path), "r")))
      const { notes, relinked } = this.linksAfter(from, target)
      for (const note of notes) relinked(note)
      // The whole process waits from here on.
      const waitAfter = patience(2000)
      try {
        // All of them rested right before, so there is hardly ever something to wait for.
        for (const note of notes)
          insist(() => {
            const version = relinked(note)
            // The index does not know yet what another program has changed or deleted.
            if (version.after === version.before) return
            this.replace(note, version.before, version.after)
            written.push({ note, ...version })
          }, waitAfter)
        // Programs that do not know the lock may have taken the name since.
        expectFree()
        this.makeFolders(from, target)
        if (isFolder) {
          renameSync(src, dest)
          for (const path of [dest, src]) flushFolder(dirname(path))
        } else insist(() => moveFile(this.root, from, target), waitAfter)
      } catch (e) {
        const waitAgain = patience(1000)
        if (existsSync(src)) for (const { note, ...links } of written) this.restore(note, links, waitAgain)
        throw e
      }
      return [...new Set([...notes, ...files, ...files.map(placeOf)])]
    })
    return { moved: files.map(placeOf), updated: written.map(({ note }) => placeOf(note)) }
  }

  /** Who could not list a folder that the file or folder comes from cannot list the new ones either. */
  private makeFolders(from: string, target: string): void {
    const access = commonAccess(foldersOf(from).map((folder) => statSync(join(this.root, folder))))
    for (const folder of foldersOf(target).map((folder) => join(this.root, folder))) {
      if (existsSync(folder)) continue
      if (access) makeFolderLike(folder, access)
      else makeFolder(folder)
    }
  }

  private restore(note: string, { before, after, back }: Relinked, waitAfter: (e: unknown) => number): void {
    try {
      insist(() => {
        const current = this.source(note)
        if (current === undefined) return
        // Another program may have saved something else in it since.
        const restored = current === after ? before : relink(current, (target) => back.get(target))
        if (restored !== current) atomicWrite(join(this.root, note), restored, this.expectText(note, current))
      }, waitAfter)
    } catch {
      // The error that stopped the rename is the one to report.
    }
  }

  /** The notes with links that would lead to another file or nowhere after this move, and what they have to become. */
  private linksAfter(from: string, to: string) {
    const [before, after] = [this.resolver(), this.resolver(from, to)]
    const moved = (path: string) => placeAfter(path, from, to)
    const leadOf = (target: string, note: string, isMarkdown: boolean) => {
      const lead = before(target, note, isMarkdown)
      return lead && { ...lead, path: moved(lead.path) }
    }
    const isSame = (a?: Lead, b?: Lead) => a?.path === b?.path && a?.anchor === b?.anchor
    const [oldFolder, newFolder] = [folderOf(from), folderOf(to)]
    /** Fermate still finds a file in the new folder of the note by the old path, but other programs need the one from there. */
    const isNear = (target: string, { path }: Lead) => {
      const name = target.split("#")[0]
      return newFolder !== oldFolder && path.startsWith(newFolder || "/") && [name, oldFolder + name].includes(path)
    }
    const isKept = (target: string, note: string, isMarkdown: boolean, lead = leadOf(target, note, isMarkdown)) =>
      !lead || (isSame(after(target, moved(note), isMarkdown), lead) && !(isMarkdown && note === from && isNear(target, lead)))
    const links = this.db.prepare("SELECT path, target, markdown FROM links ORDER BY path").all() as { path: string; target: string; markdown: number }[]
    const notes = [...new Set(links.filter((l) => !isKept(l.target, l.path, l.markdown === 1)).map((l) => l.path))]

    const relinked = (note: string): Relinked => {
      const source = this.source(note) ?? ""
      const place = moved(note)
      const targets: string[] = []
      const leads: (Lead | undefined)[] = []
      const changed = relink(source, (target, isMarkdown) => {
        const lead = leadOf(target, note, isMarkdown)
        targets.push(target)
        leads.push(lead)
        if (!lead || isKept(target, note, isMarkdown, lead)) return undefined
        // Other programs take the path of a Markdown link as relative to its note.
        if (isMarkdown) return { name: posix.relative(posix.dirname(place), lead.path), anchor: lead.anchor }
        const path = lead.path.replace(/\.md$/i, "")
        const names = [fileName(path), path, lead.path]
        const leadsThere = (name: string) => isSame(after(name + lead.anchor, place), lead)
        // If the rename is killed before the file moves, the next one takes the file that the link leads to until then for the right one.
        const isSafe = (name: string) => leadsThere(name) && [undefined, lead.path].includes(leadOf(name + lead.anchor, note, false)?.path)
        return { name: names.find(isSafe) ?? names.slice(1).find(leadsThere) ?? path, anchor: lead.anchor }
      })
      const now: (Lead | undefined)[] = []
      const back: Relinked["back"] = new Map()
      relink(changed, (target, isMarkdown) => {
        const [old, anchor] = [targets[now.length], leads[now.length]?.anchor]
        if (anchor !== undefined && old !== target) back.set(target, { name: old.slice(0, old.length - anchor.length), anchor })
        now.push(after(target, place, isMarkdown))
        return undefined
      })
      if (now.length !== leads.length || leads.some((lead, i) => lead && !isSame(lead, now[i]))) throw new Error(`Invalid path: ${to} would break a link in ${note}`)
      return { before: source, after: changed, back }
    }
    return { notes, relinked }
  }

  trash(rel: string): Promise<{ path: string }> {
    return this.locked(() => {
      rel = this.canonical(rel)
      const src = join(this.root, rel)
      if (!existsSync(src)) throw new NotFoundError(`Not found: ${rel}`)
      let dest = ""
      this.reindexAll(() => {
        this.expectFolders(rel)
        let folder = join(this.root, ".trash")
        makeFolder(folder)
        for (const path of foldersOf(rel)) folder = this.trashFolder(folder, path)
        const name = fileName(rel)
        dest = join(folder, name)
        for (let i = 2; existsSync(dest); i++) dest = join(folder, name.replace(/(\.[^.]+)?$/, ` ${i}$1`))
        moveFile(this.root, rel, relative(this.root, dest))
        return [rel]
      })
      this.emit("event", { type: "file", path: rel, deleted: true } satisfies VaultEvent)
      return { path: relative(this.root, dest).split(sep).join("/") }
    })
  }

  /** A folder in the trash for this one that the same users may use. */
  private trashFolder(parent: string, path: string): string {
    const original = statSync(join(this.root, path))
    for (let i = 1; ; i++) {
      const folder = join(parent, i === 1 ? fileName(path) : `${fileName(path)} ${i}`)
      const found = ifPresent(() => lstatSync(folder))
      if (!found) makeFolderLike(folder, original)
      else if (!found.isDirectory() || !isFolderLike(found, original)) continue
      return folder
    }
  }

  cards(): CardRow[] {
    if (!this.cardCache) {
      const rows = this.db.prepare("SELECT data FROM cards ORDER BY path").all() as { data: string }[]
      const cards = rows.map((r) => {
        const c = JSON.parse(r.data) as Card
        return { ...c, course: courseOf(c.path, this.courses)?.id }
      })
      const places = new Map([...new Set(cards.map((c) => c.path))].sort(comparePaths).map((path, i) => [path, i]))
      cards.sort((a, b) => places.get(a.path)! - places.get(b.path)! || a.line - b.line)
      const before = this.cardMap
      // A copied note has the same ids, the first one counts.
      this.cardMap = new Map()
      for (const c of cards) {
        if (!this.cardMap.has(c.key)) this.cardMap.set(c.key, c)
        // A temporary id that another card has now no longer stands for the one that had it.
        if (this.assigned.has(c.tempId) && this.assigned.get(c.tempId) !== c.blockId) this.assigned.delete(c.tempId)
      }
      this.cardCache = [...this.cardMap.values()]
      // A card that moved to another note may have another course, and with it another schedule.
      const moved = new Set([...this.states.keys()].filter((k) => before?.get(k)?.course !== this.cardMap!.get(k)?.course))
      if (moved.size) {
        const entries = this.entries.filter((e) => isUndo(e) || moved.has(e.key))
        for (const [key, state] of replay(entries, (k) => this.optsFor(k))) this.states.set(key, state)
      }
    }
    return this.cardCache
  }

  cardByKey(key: string): CardRow | undefined {
    this.cards()
    const hit = this.cardMap!.get(key)
    if (hit || !key.startsWith("h-")) return hit
    const [temp, variant] = key.split(":")
    const id = this.assigned.get(temp)
    // The text may have changed since this vault gave the id, and another program may have given it.
    return (id && this.cardMap!.get(`${id}:${variant}`)) || this.cards().find((c) => c.tempId === temp && c.variant === variant)
  }

  state(key: string): CardState | undefined {
    this.cards()
    return this.states.get(key)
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

  /** Everything to study now, without the next dates that `due` works out for each card. */
  queue(opts: { course?: string; path?: string; now?: Date } = {}): CardRow[] {
    const p = opts.path
    const cards = p ? this.cards().filter((c) => c.path === p || c.path.startsWith(`${p.replace(/\/$/, "")}/`)) : this.cards()
    return dueQueue(cards, this.states, this.courses, opts.now ?? this.now(), opts.course, this.cards())
  }

  due(opts: { course?: string; path?: string; limit?: number; now?: Date } = {}): DueCard[] {
    const now = opts.now ?? this.now()
    return this.queue({ ...opts, now })
      .slice(0, opts.limit ?? 500)
      .map((c) => this.toDue(c, now))
  }

  private review(id?: string): Review | undefined {
    return this.entries.find((e): e is Review => !isUndo(e) && e.id === id)
  }

  /**
   * An answer that is sent again with the same `id` counts once. With `reps`, the number of reviews the
   * card had when it was shown, it only counts if the card was not graded since.
   */
  grade(key: string, rating: Grade4, opts: { ms?: number; src?: string; now?: Date; id?: string; reps?: number } = {}): Promise<DueCard> {
    const now = opts.now ?? this.now()
    return this.withReviews((unsaved) => {
      let card = this.cardByKey(key)
      if (!card) throw new NotFoundError(`Card not found: ${key}`)
      if (!card.blockId) {
        const { path, tempId } = card
        this.ensureIdsLocked(path, [tempId])
        card = this.cardByKey(key)
        if (!card?.blockId) throw new ConflictError(path, "", "")
      }
      const row = card
      // Without an id, the same answer after an error is taken for the one that failed.
      const id = opts.id ?? unsaved.find((e) => !isUndo(e) && e.key === row.key && e.rating === rating)?.id
      if (this.review(id)) return this.toDue(row, now)
      const before = this.states.get(row.key)?.card
      if (opts.reps !== undefined && opts.reps !== (before?.reps ?? 0)) throw new GradedError(row.key)
      const ts = reviewTime(before, now).toISOString()
      this.appendEntries([{ id: id ?? newId(), key: row.key, rating, ts, ms: opts.ms, src: opts.src }])
      this.emit("event", { type: "reviews" } satisfies VaultEvent)
      return this.toDue(row, now)
    })
  }

  importReviews(reviews: Review[]): Promise<number> {
    return this.withReviews(() => {
      const known = new Set(this.entries.map((e) => e.id))
      const fresh = reviews.filter((r) => !known.has(r.id)).sort((a, b) => a.ts.localeCompare(b.ts))
      if (!fresh.length) return 0
      this.appendEntries(fresh)
      this.emit("event", { type: "reviews" } satisfies VaultEvent)
      return fresh.length
    })
  }

  /** Takes back the review with this id, or else the last one. */
  undo(id?: string): Promise<{ key: string } | undefined> {
    return this.withReviews(() => {
      const review = id === undefined ? lastReview(this.entries) : this.review(id)
      if (!review) return undefined
      if (!undoneIds(this.entries).has(review.id)) {
        this.appendEntries([{ id: newId("u"), undo: review.id, ts: this.now().toISOString() }])
        this.emit("event", { type: "reviews" } satisfies VaultEvent)
      }
      return { key: review.key }
    })
  }

  reviewEntries(): readonly LogEntry[] {
    return this.entries
  }

  stats(course?: string, now = this.now()): Stats {
    const cards = this.cards().filter((c) => inCourse(c, course))
    const courses = course === undefined ? this.courses : this.courses.filter((c) => c.id === course)
    const reviewed = cards.flatMap(({ key }) => (this.states.has(key) ? [[key, this.states.get(key)!] as const] : []))
    // Reviews of deleted cards have no course.
    return computeStats(cards, course === undefined ? this.states : new Map(reviewed), courses, now)
  }

  plan(now = this.now()) {
    const last = Math.max(0, ...this.courses.map((c) => (c.exam ? daysUntil(c.exam, now) + 1 : 0)))
    return studyPlan(this.cards(), this.states, this.courses, now, Math.min(60, Math.max(14, last)))
  }

  /** Lines with words that start with those of the text, the best first. After them come lines where some of the words are only in the names of the note. */
  search(q: string, limit = 30): SearchHit[] {
    const words = [...new Set(searchWords(q))].slice(0, MAX_WORDS).map((word) => `"${word}"*`)
    if (!words.length) return []
    const own = `{title text} : (${words.join(" ")})`
    return this.repaired(() => {
      const hits = this.linesWith(own, words.length, limit)
      if (words.length === 1 || hits.length >= limit) return hits
      return [...hits, ...this.linesWith(`({title text} : (${words.join(" OR ")}) AND ${words.join(" ")}) NOT ${own}`, words.length, limit - hits.length)]
    })
  }

  private linesWith(match: string, words: number, limit: number): SearchHit[] {
    const rows = this.db
      .prepare(
        `SELECT files.path, files.title, fts.rowid & 0xffffffff AS line, bid, length(text) > $long AS isLong,
           iif(length(text) > $long, highlight(fts, 2, '[[[', ']]]'), snippet(fts, 2, '[[[', ']]]', '…', 14)) AS snippet
         FROM fts JOIN files ON files.id = fts.rowid >> 32 WHERE fts MATCH $match ORDER BY bm25(fts, 4.0, 1.0, 1.0), files.path, fts.rowid LIMIT $limit`,
      )
      .all({ long: LONG_TEXT / words, match, limit }) as { path: string; title: string; line: number; bid: string | null; isLong: number; snippet: string }[]
    return rows.map((r) => ({ path: r.path, title: r.title, line: Number(r.line), blockId: r.bid ?? undefined, snippet: (r.isLong ? cut(r.snippet) : r.snippet).replaceAll("\u200b", "") }))
  }

  /** The notes with these words next to each other in their text. */
  notesWith(words: string): { path: string; title: string }[] {
    const phrase = searchWords(words).join(" ")
    if (!phrase) return []
    const find = () => this.db.prepare("SELECT path, title FROM files WHERE id IN (SELECT rowid >> 32 FROM fts WHERE fts MATCH ?) ORDER BY path").all(`text : "${phrase}"`)
    return this.repaired(find) as { path: string; title: string }[]
  }

  resolve(target: string, from?: string): string | undefined {
    return this.lead(target, from)?.path
  }

  /** Where a link in the note `from` leads. */
  lead(target: string, from?: string, isMarkdown = false): Lead | undefined {
    return this.resolver()(target, from, isMarkdown)
  }

  /** Finds the file that a link in the note `near` leads to, now or once `from` has moved to `to`. */
  private resolver(from = "", to = ""): (target: string, near?: string, isMarkdown?: boolean) => Lead | undefined {
    const paths = new Map<string, string>()
    const names = new Map<string, string[]>()
    for (const { place } of this.db.prepare(`SELECT ${PLACE_AFTER} AS place FROM files ORDER BY place`).all({ from, to }) as { place: string }[]) {
      const path = pathKey(place)
      const name = path.slice(path.lastIndexOf("/") + 1)
      if (!paths.has(path)) paths.set(path, place)
      if (!names.get(name)?.push(place)) names.set(name, [place])
    }
    let aliases: Map<string, string> | undefined

    /** The path is without anchor. Other programs look for the target of a Markdown link next to its note. */
    const find = (path: string, dir: string, isRelative: boolean) => {
      if (path.split("/").includes("..")) return paths.get(pathKey(posix.join(dir, path)))
      const wanted = pathKey(path)
      const direct = (isRelative && paths.get(pathKey(dir + path))) || paths.get(wanted)
      if (direct) return direct
      const hits = (names.get(wanted.split("/").pop()!) ?? []).filter((p) => !wanted.includes("/") || pathKey(p).endsWith(`/${wanted}`))
      return hits.sort((a, b) => Number(!a.startsWith(dir)) - Number(!b.startsWith(dir)) || a.length - b.length)[0]
    }
    return (target, near, isMarkdown = false) => {
      const dir = folderOf(near ?? "")
      const parts = target.split("#")
      // The name of a file may have a `#` itself, so as much as possible counts as its name. A Markdown link is an address, where the anchor begins at the first one.
      for (let n = isMarkdown ? 1 : parts.length; n > 0; n--) {
        const anchor = ["", ...parts.slice(n)].join("#")
        const link = parts.slice(0, n).join("#")
        const name = (anchor ? link.trimEnd() : link).replace(/^\.?\//, "")
        if (!name) return near === undefined ? undefined : { path: near, anchor }
        const isRelative = isMarkdown && !link.startsWith("/")
        const files = [name, `${name}.md`]
        // `Cell` is a note rather than a file without an ending, `Cell.pdf` the file rather than `Cell.pdf.md`.
        if (!name.slice(folderOf(name).length).includes(".")) files.reverse()
        const path = find(files[0], dir, isRelative) ?? find(files[1], dir, isRelative) ?? (aliases ??= this.aliases(from, to)).get(aliasKey(name))
        if (path) return { path, anchor }
      }
      return undefined
    }
  }

  /** An alias of several notes belongs to the first. */
  aliases(from = "", to = ""): Map<string, string> {
    const out = new Map<string, string>()
    const notes = this.db.prepare(`SELECT ${PLACE_AFTER} AS place, fm FROM files WHERE fm LIKE '%alias%' ORDER BY place DESC`).all({ from, to })
    for (const { place, fm } of notes as { place: string; fm: string }[]) {
      for (const alias of aliasesOf(JSON.parse(fm))) out.set(aliasKey(alias), place)
    }
    return out
  }

  backlinks(rel: string): Backlink[] {
    const rows = this.db
      .prepare(`SELECT l.path, l.line, l.target, l.markdown, f.title FROM links l JOIN files f ON f.path = l.path WHERE l.path != ? ORDER BY l.path, l.line`)
      .all(rel) as { path: string; line: number; target: string; markdown: number; title: string }[]
    const lines = new Map<string, string[] | undefined>()
    const resolve = this.resolver()
    return rows
      .filter((r) => resolve(r.target, r.path, r.markdown === 1)?.path === rel)
      .filter((r, i, all) => r.path !== all[i - 1]?.path || r.line !== all[i - 1].line)
      .flatMap((r) => {
        // Another program may have deleted the note a moment ago.
        if (!lines.has(r.path)) lines.set(r.path, ifPresent(() => readFileSync(join(this.root, r.path), "utf8"))?.split(/\r?\n/))
        const text = lines.get(r.path)
        return text ? [{ path: r.path, title: r.title, line: Number(r.line), text: (text[Number(r.line)] ?? "").trim() }] : []
      })
  }

  tagsOf(rel: string): string[] {
    const r = this.db.prepare("SELECT tags FROM files WHERE path = ?").get(rel) as { tags: string | null } | undefined
    return r?.tags ? (JSON.parse(r.tags) as string[]) : []
  }

  /** Upper and lower case are the same tag, which is written as in the first note. */
  tags(): { tag: string; count: number }[] {
    const counts = new Map<string, { tag: string; count: number }>()
    for (const r of this.db.prepare("SELECT tags FROM files WHERE tags IS NOT NULL ORDER BY path").all() as { tags: string }[]) {
      const counted = new Set<string>()
      for (const tag of JSON.parse(r.tags) as string[]) {
        const key = tag.toLowerCase()
        if (counted.has(key)) continue
        counted.add(key)
        const known = counts.get(key)
        if (known) known.count++
        else counts.set(key, { tag, count: 1 })
      }
    }
    return [...counts.values()].sort((a, b) => b.count - a.count)
  }
}

/** Aliases are found without extension and in any case. */
const aliasKey = (name: string) => pathKey(name.replace(/\.md$/i, "").replace(/^\.?\//, ""))

/** Names are found in any case, and with letters whose accents are separate, as macOS may write them. */
const pathKey = (path: string) => path.normalize("NFC").toLowerCase()

const aliasesOf = ({ aliases, alias }: Record<string, unknown>): string[] => {
  const names = aliases ?? alias
  const list = Array.isArray(names) ? names.filter((name) => typeof name !== "object") : typeof names === "string" ? names.split(",") : []
  return list.map((name) => String(name).trim()).filter(Boolean)
}

/** A line with only an id. It belongs to the code or table above. */
const ONLY_ID = /^\s*\^[A-Za-z0-9-]+\s*$/

/** SQLite splits text only between words, so every character of Chinese and Japanese becomes one. */
const forSearch = (text: string) => text.normalize("NFC").replace(EACH_UNSPACED, "\u200b$&\u200b")
const EACH_UNSPACED = new RegExp(`[${UNSPACED}]`, "gu")

/** More words in a search would hardly find anything else, but each one takes time in every line. */
const MAX_WORDS = 32
/** SQLite compares all hits in a text with each other for the best part of it, which takes minutes for many thousands. */
const LONG_TEXT = 4000

/** The part of a long text around the first hit. */
function cut(marked: string): string {
  const at = Math.max(0, marked.indexOf("[[[") - 40)
  const part = marked.slice(at, at + 200)
  const [open, close] = [part.lastIndexOf("[[["), part.lastIndexOf("]]]")]
  // A hit that is cut in two is left out, or only its start is shown if it is the first one.
  const shown = open <= close ? part : open > part.indexOf("[[[") ? part.slice(0, open) : `${part}]]]`
  return `${at ? "…" : ""}${shown}${at + shown.length < marked.length ? "…" : ""}`
}

const searchWords = (text: string) =>
  forSearch(text)
    .split(/[^\p{L}\p{N}\p{M}_\u200b]+/u)
    .filter((word) => /[\p{L}\p{N}]/u.test(word))

export function setFrontmatter(src: string, patch: Record<string, string | number | boolean | null>): string {
  if (src.startsWith("\uFEFF")) return `\uFEFF${setFrontmatter(src.slice(1), patch)}`
  const eol = lineEnding(src)
  const lines = src.split(/(?<=\n)/)
  let end = -1
  if (/^---\r?\n/.test(src)) end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\r?\n?$/.test(l))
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
    } else if (i >= 0) head[i] = fmt(k, v) + eol
    else head.push(fmt(k, v) + eol)
  }
  return [lines[0], ...head, ...lines.slice(end)].join("")
}
