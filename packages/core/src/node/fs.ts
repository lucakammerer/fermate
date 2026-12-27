import { createHash, randomBytes } from "node:crypto"
import { type Stats, chmodSync, closeSync, existsSync, fchmodSync, fchownSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

export const sha1 = (s: string) => createHash("sha1").update(s).digest("hex")

/** Who may read and write the file stays the same as for the one it replaces. */
export function atomicWrite(abs: string, content: string | Uint8Array, replaced = abs): void {
  mkdirSync(dirname(abs), { recursive: true })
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
    renameSync(tmp, abs)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}

/** Some file systems have no permissions, and only root can give a file to another user or to a group that the writer is not in. */
function keepAccess(fd: number, { uid, gid, mode }: Pick<Stats, "uid" | "gid" | "mode">): void {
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
  // Another group is one of the writer, to which the note was as to all others.
  succeeds(() => fchmodSync(fd, isSameGroup ? mode : (mode & ~0o070) | ((mode & 0o007) << 3)))
}

/** The same users may read and write the folder as `like`, and its owner can always use it. */
export function makeFolderLike(folder: string, { uid, gid, mode }: Stats): void {
  mkdirSync(folder, 0o700)
  const fd = openSync(folder, "r")
  try {
    keepAccess(fd, { uid, gid, mode: mode | 0o700 })
  } finally {
    closeSync(fd)
  }
}

/** Whether the same users may use both folders. Who is the owner or the group does not matter if they may do no more than the others. */
export function isSharedAlike(a: Stats, b: Stats): boolean {
  const [group, others] = [(a.mode >> 3) & 7, a.mode & 7]
  return (a.mode & 0o77) === (b.mode & 0o77) && (a.gid === b.gid || group === others) && (a.uid === b.uid || group === 7)
}

const isOwn = ({ uid }: Stats) => uid === (process.geteuid?.() ?? uid)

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
  atomicWrite(to, readFileSync(from), from)
  try {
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
      if (code !== "EACCES" || isOwn(statSync(path!))) throw e
    }
  })
}

export class ConflictError extends Error {
  constructor(
    readonly path: string,
    readonly current: string,
    readonly hash: string,
  ) {
    super(`Conflict: ${path} changed on disk`)
  }
}
