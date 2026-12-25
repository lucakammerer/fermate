import { createHash, randomBytes } from "node:crypto"
import { type Stats, closeSync, existsSync, fchmodSync, fchownSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs"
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
function keepAccess(fd: number, { uid, gid, mode }: Stats): void {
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

export class ConflictError extends Error {
  constructor(
    readonly path: string,
    readonly current: string,
    readonly hash: string,
  ) {
    super(`Conflict: ${path} changed on disk`)
  }
}
