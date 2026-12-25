import { createHash, randomBytes } from "node:crypto"
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, basename } from "node:path"

export const sha1 = (s: string) => createHash("sha1").update(s).digest("hex")

export function atomicWrite(abs: string, content: string | Uint8Array): void {
  mkdirSync(dirname(abs), { recursive: true })
  const tmp = join(dirname(abs), `.${basename(abs)}.${randomBytes(4).toString("hex")}.tmp`)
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

export class ConflictError extends Error {
  constructor(
    readonly path: string,
    readonly current: string,
    readonly hash: string,
  ) {
    super(`Conflict: ${path} changed on disk`)
  }
}

export class Mutex {
  private tails = new Map<string, Promise<unknown>>()

  run<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    const tail = next.catch(() => {})
    this.tails.set(key, tail)
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key)
    })
    return next
  }
}
