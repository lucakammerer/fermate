import { createHash, randomBytes } from "node:crypto"
import { type Stats, chmodSync, closeSync, existsSync, fchmodSync, fchownSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { dataDir } from "../schedule"

export const sha1 = (s: string) => createHash("sha1").update(s).digest("hex")

/**
 * Who may read and write the file stays the same as for the one it replaces. Changes nothing and returns false if
 * `isCurrent` does so once the content is on the disk.
 */
export function atomicWrite(abs: string, content: string | Uint8Array, isCurrent = () => true, replaced = abs): boolean {
  // A link stays one, and the file it leads to gets the text.
  const isLink = ifPresent(() => lstatSync(abs))?.isSymbolicLink()
  if (isLink) abs = realpathSync(abs)
  makeFolder(dirname(abs))
  const tmp = join(dirname(abs), `.${randomBytes(8).toString("hex")}.tmp`)
  try {
    const old = ifPresent(() => statSync(replaced))
    const fd = openSync(tmp, "w", old ? 0o600 : 0o666)
    try {
      if (old) keepAccess(fd, old)
      // `writeSync` stops without an error where the disk is full.
      writeFileSync(fd, content)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    if (!isCurrent()) {
      rmSync(tmp)
      return false
    }
    renameSync(tmp, abs)
    // Callers only know the folder of the link.
    if (isLink) flushFolder(dirname(abs))
    return true
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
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

/** At no time is the file in neither place. */
export function moveFile(from: string, to: string): void {
  if (statSync(from).isDirectory()) throw Object.assign(new Error(`EISDIR: ${from} is a folder`), { code: "EISDIR" })
  // From its new place, a link could lead elsewhere.
  if (lstatSync(from).isSymbolicLink()) return moveCopy(from, to)
  try {
    // Unlike a copy, this also moves what another program saves at the same time.
    renameSync(from, to)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e
    return moveCopy(from, to)
  }
  try {
    for (const path of [to, from]) flushFolder(dirname(path))
  } catch (e) {
    if (!existsSync(from)) renameSync(to, from)
    throw e
  }
}

function moveCopy(from: string, to: string): void {
  atomicWrite(to, readFileSync(from), undefined, from)
  try {
    // The original must not be gone before the copy is on the disk.
    flushFolder(dirname(to))
    unlinkSync(from)
  } catch (e) {
    // If the file is gone all the same, the copy is the only one.
    if (existsSync(from)) rmSync(to, { force: true })
    throw e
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

/** The card has other reviews than when it was shown, for example one from another window. */
export class GradedError extends Error {
  constructor(readonly key: string) {
    super(`Already graded: ${key}`)
  }
}

/** The folder of Fermate in this vault, also when it is not there yet. */
export const vaultDir = (root: string) => join(root, dataDir((dir) => existsSync(join(root, dir))))
