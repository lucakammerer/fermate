import { createHash, randomBytes } from "node:crypto"
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

export const sha1 = (s: string) => createHash("sha1").update(s).digest("hex")

export function atomicWrite(abs: string, content: string | Uint8Array): void {
  mkdirSync(dirname(abs), { recursive: true })
  const tmp = join(dirname(abs), `.${randomBytes(8).toString("hex")}.tmp`)
  try {
    const fd = openSync(tmp, "w")
    try {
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

/** At no time is the file in neither place. */
export function moveFile(from: string, to: string): void {
  atomicWrite(to, readFileSync(from))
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
