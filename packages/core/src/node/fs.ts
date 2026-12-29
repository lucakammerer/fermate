import { createHash, randomBytes } from "node:crypto"
import { type Stats, chmodSync, closeSync, existsSync, fchmodSync, fchownSync, fstatSync, fsyncSync, futimesSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { dataDir } from "../schedule"

export const sha1 = (s: string) => createHash("sha1").update(s).digest("hex")

/**
 * How long nobody may have written a file for its text to count as whole. Other programs empty a file first and write
 * the text a moment later, a long one in parts.
 */
export const REST = 200

/**
 * `wait` is how long the file still has to rest. A time far in the future says nothing. `ahead` is how much the clock of
 * the disk is ahead of the one here.
 */
export function readResting(abs: string, ahead = 0): { data: Buffer; mtime: number; wait: number } {
  const fd = openSync(abs, "r")
  try {
    const data = readFileSync(fd)
    const { mtimeMs } = fstatSync(fd)
    const age = Date.now() + ahead - mtimeMs
    return { data, mtime: mtimeMs, wait: Math.abs(age) < REST ? Math.ceil(REST - age) + 10 : 0 }
  } finally {
    closeSync(fd)
  }
}

/** Throws while another program writes the file, which is `path` in the vault. */
function readWhole(abs: string, path: string): Buffer {
  const { data, wait } = readResting(abs)
  if (wait) throw new UnsettledError(path, data.toString(), wait)
  return data
}

/**
 * Who may read and write the file stays the same as for the one it replaces. Changes nothing if `check` throws, which
 * looks at the file once the content is on the disk.
 */
export function atomicWrite(abs: string, content: string | Uint8Array, check: (abs: string, ahead: number) => void = () => {}): void {
  // A link stays one, and the file it leads to gets the text.
  const isLink = ifPresent(() => lstatSync(abs))?.isSymbolicLink()
  if (isLink) abs = realpathSync(abs)
  const old = ifPresent(() => statSync(abs))
  const replaced = nameBeside(abs)
  try {
    writeBeside(abs, content, old, (tmp, ahead) => {
      try {
        linkSync(abs, replaced)
      } catch {
        // Some file systems have no hard links, and then the first look has to do.
      }
      check(abs, ahead)
      renameSync(tmp, abs)
      if (!existsSync(replaced)) return true
      try {
        check(replaced, ahead)
      } catch (e) {
        // SMB under Linux cannot open a file by another name while a program has it open.
        if ("syscall" in (e as Error) && isResting(replaced)) return true
        // A program that opened the file right before goes on writing to the old one, so that one gets its place back.
        renameSync(replaced, abs)
        throw e
      }
      return true
    })
  } finally {
    try {
      rmSync(replaced, { force: true })
    } catch {
      // It takes up space, but the change is done.
    }
  }
  // Callers only know the folder of the link.
  if (isLink) flushFolder(dirname(abs))
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** Whether nobody adds to a file that cannot be read. */
function isResting(abs: string): boolean {
  const { size } = statSync(abs)
  pause(REST)
  return statSync(abs).size === size
}

/** Changes nothing and returns false if there is a file already, also one that another program adds at the last moment. */
export function writeNew(abs: string, content: string | Uint8Array, like?: Stats): boolean {
  return writeBeside(abs, content, like, (tmp) => {
    try {
      linkSync(tmp, abs)
    } catch {
      // Some file systems have no hard links.
      if (ifPresent(() => lstatSync(abs))) return false
      renameSync(tmp, abs)
    }
    return true
  })
}

const nameBeside = (abs: string) => join(dirname(abs), `.${randomBytes(8).toString("hex")}.tmp`)

/** `place` gets a file with the content that is on the disk, and how much its clock is ahead. It is newer than `like`, and the same users may read and write it. */
function writeBeside(abs: string, content: string | Uint8Array, like: Stats | undefined, place: (tmp: string, ahead: number) => boolean): boolean {
  makeFolder(dirname(abs))
  const tmp = nameBeside(abs)
  let ahead: number
  try {
    const fd = openSync(tmp, "w", like ? 0o600 : 0o666)
    try {
      if (like) keepAccess(fd, like)
      // `writeSync` stops without an error where the disk is full.
      writeFileSync(fd, content)
      const { mtimeMs } = fstatSync(fd)
      ahead = mtimeMs - Date.now()
      try {
        // It is whole, and who does not have it from the index sees that by its time. The clock of a disk goes in steps of
        // up to 16 ms. A folder sync keeps the newer file, so it is not older than the one it replaces.
        futimesSync(fd, mtimeMs / 1000, Math.max(mtimeMs - REST - 20, (like?.mtimeMs ?? 0) + 1) / 1000)
      } catch {
        // Only its owner can set the time of a file, and some file systems cannot at all.
      }
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    return place(tmp, ahead)
  } finally {
    rmSync(tmp, { force: true })
  }
}

/** What a program that was killed while it wrote left behind. One that still writes takes no hour. */
export function removeLeftover(abs: string): void {
  if (!/^\.[0-9a-f]{16}\.tmp$/.test(basename(abs))) return
  try {
    if (Date.now() - statSync(abs).mtimeMs > 3_600_000) unlinkSync(abs)
  } catch {
    // It takes up space, but does no harm.
  }
}

/** What Windows and some file systems answer, which cannot flush folders. */
const CANNOT_FLUSH = ["EACCES", "EINVAL", "EISDIR", "ENOTSUP", "EPERM"]

/** Until a folder is on the disk, a power cut can take what is new in it, or bring back the file that was replaced. */
export function flushFolder(folder: string): void {
  try {
    // One that is gone does not need it.
    ifPresent(() => {
      const fd = openSync(folder, "r")
      try {
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
    })
  } catch (e) {
    if (!CANNOT_FLUSH.includes((e as NodeJS.ErrnoException).code!)) throw e
  }
}

/** Also makes the folders above, all with their names on the disk. */
export function makeFolder(folder: string): void {
  const parents: string[] = []
  for (let missing = folder; !existsSync(missing) && dirname(missing) !== missing; missing = dirname(missing)) parents.push(dirname(missing))
  mkdirSync(folder, { recursive: true })
  for (const parent of parents) flushFolder(parent)
}

type Access = Pick<Stats, "uid" | "gid" | "mode">

/** To another group a file or folder is as to all others. */
const forOtherGroup = (mode: number) => (mode & ~0o070) | ((mode & 0o007) << 3)
const modeFor = (group: number, { gid, mode }: Access) => (group === gid ? mode : forOtherGroup(mode))

/** Some file systems have no permissions, and only root can give a file to another user or to a group that the writer is not in. */
function keepAccess(fd: number, { uid, gid, mode }: Access): void {
  const succeeds = (change: () => void) => {
    try {
      change()
      return true
    } catch {
      // The note can still be written.
      return false
    }
  }
  const isSameGroup = succeeds(() => fchownSync(fd, -1, gid))
  succeeds(() => fchownSync(fd, uid, -1))
  // Another group is one of the writer.
  succeeds(() => fchmodSync(fd, isSameGroup ? mode : forOtherGroup(mode)))
}

/** The same users may read and write the folder as `like`, and its owner can always use it. */
export function makeFolderLike(folder: string, { uid, gid, mode }: Access): void {
  mkdirSync(folder, 0o700)
  const fd = openSync(folder, "r")
  try {
    keepAccess(fd, { uid, gid, mode: mode | 0o700 })
  } finally {
    closeSync(fd)
  }
  flushFolder(dirname(folder))
}

/** Lets nobody list or use a folder who may not do that with all of these. */
export function commonAccess(folders: Access[]): Access | undefined {
  const [first] = folders.toSorted((a, b) => (a.mode & 0o77) - (b.mode & 0o77))
  return first && { uid: first.uid, gid: first.gid, mode: folders.reduce((mode, folder) => mode & modeFor(first.gid, folder), first.mode) }
}

/** Whether the folder is for the same users as `like`, as far as `makeFolderLike` can do that. Who is the owner does not matter if the group may do the same. */
export function isFolderLike(folder: Access, like: Access): boolean {
  return (folder.mode & 0o77) === (modeFor(folder.gid, like) & 0o77) && (folder.uid === like.uid || (folder.mode & 0o70) === 0o70)
}

const isOwn = ({ uid }: Stats) => uid === (process.geteuid?.() ?? uid)

/** The innermost place that can be seen belongs to the user who keeps the path private. */
function isKeptByOwner(path: string): boolean {
  try {
    return isOwn(statSync(path))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EACCES") throw e
    return isKeptByOwner(dirname(path))
  }
}

/** The place for what only this user may read. If the file belongs to another user, this one gets one of their own. */
export function ownFile(dir: string, name: string): string {
  const first = join(dir, name)
  const found = ifPresent(() => statSync(first))
  const file = !found || isOwn(found) ? first : join(dir, name.replace(".", `-${process.geteuid!()}.`))
  try {
    closeSync(openSync(file, "wx", 0o600))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e
    try {
      chmodSync(file, 0o600)
    } catch {
      // Some file systems have no permissions.
    }
  }
  return file
}

/** At no time is the file in neither place. The paths are in the folder `root`. Throws an `UnsettledError` if it has to be copied while another program writes it. */
export function moveFile(root: string, source: string, target: string): void {
  const [from, to] = [join(root, source), join(root, target)]
  if (statSync(from).isDirectory()) throw Object.assign(new Error(`EISDIR: ${from} is a folder`), { code: "EISDIR" })
  // From its new place, a link could lead elsewhere.
  if (lstatSync(from).isSymbolicLink()) return moveCopy(root, source, target)
  try {
    // Unlike a copy, this also moves what another program saves at the same time.
    renameSync(from, to)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e
    return moveCopy(root, source, target)
  }
  try {
    for (const path of [to, from]) flushFolder(dirname(path))
  } catch (e) {
    if (!existsSync(from)) renameSync(to, from)
    throw e
  }
}

function moveCopy(root: string, source: string, target: string): void {
  const [from, to] = [join(root, source), join(root, target)]
  const content = readWhole(from, source)
  if (!writeNew(to, content, statSync(from))) throw new Error(`Invalid path: ${target} already exists`)
  let isMoved = false
  try {
    // The original must not be gone before the copy is on the disk.
    flushFolder(dirname(to))
    // What another program has saved meanwhile is not in the copy.
    const current = readWhole(from, source)
    if (!content.equals(current)) throw new UnsettledError(source, current.toString(), 0)
    unlinkSync(from)
    isMoved = true
  } finally {
    // If the file is gone all the same, the copy is the only one.
    if (!isMoved && existsSync(from)) rmSync(to, { force: true })
  }
}

/** Undefined if the file is gone, as other programs can delete it at any time. */
export function ifPresent<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException
    if (code !== "ENOENT" && code !== "ENOTDIR") throw e
  }
}

/** Also undefined if another user keeps the file or folder private. */
export function ifShared<T>(read: () => T): T | undefined {
  return ifPresent(() => {
    try {
      return read()
    } catch (e) {
      const { code, path } = e as NodeJS.ErrnoException
      if (code !== "EACCES" || isKeptByOwner(path!)) throw e
    }
  })
}

export class ConflictError extends Error {
  constructor(
    readonly path: string,
    readonly current: string,
    readonly hash: string,
    /** Nothing is lost, as the vault had this save already, and what is there now is newer. */
    readonly arrived = false,
  ) {
    super(`Conflict: ${path} changed on disk`)
  }
}

/** Another program is writing the note or has just changed it. After `wait` it is worth another try. */
export class UnsettledError extends ConflictError {
  constructor(
    path: string,
    current: string | undefined,
    readonly wait: number,
  ) {
    super(path, current ?? "", current === undefined ? "" : sha1(current))
  }
}

/**
 * Returns how long to wait before another try after this error. The first tries are free, but a program that never stops
 * would keep all others waiting, so this throws after a second for the same note, and after `longest` for all of them.
 */
export function patience(longest = 10_000): (e: unknown) => number {
  const notes = new Map<string, { end: number; tries: number }>()
  let end: number | undefined
  return (e) => {
    if (!(e instanceof UnsettledError)) throw e
    const now = performance.now()
    end ??= now + longest
    const note = notes.get(e.path) ?? { end: now + 1000, tries: 0 }
    notes.set(e.path, note)
    if (now > end || (++note.tries > 2 && now > note.end)) throw new ConflictError(e.path, e.current, e.hash)
    return e.wait
  }
}

/** Tries again until no other program writes the note. All of this one waits, so it is only for a move that has begun and cannot start again. */
export function insist<T>(run: () => T, waitAfter: (e: unknown) => number): T {
  for (;;) {
    try {
      return run()
    } catch (e) {
      pause(waitAfter(e))
    }
  }
}

/** The card has other reviews than when it was shown, for example one from another window. */
export class GradedError extends Error {
  constructor(readonly key: string) {
    super(`Already graded: ${key}`)
  }
}

/** The folder of Fermate in this vault, also when it is not there yet. */
export const vaultDir = (root: string) => join(root, dataDir((dir) => existsSync(join(root, dir))))
