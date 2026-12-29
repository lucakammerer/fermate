import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

export const here = dirname(fileURLToPath(import.meta.url))
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const core = (tree) => import(pathToFileURL(join(resolve(tree), "packages/core/src/node/index.ts")).href)

export function vaultWith(files) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "check-")))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return dir
}

/** Every file below, also in the trash, without the folder of Fermate. */
export function allFiles(dir, out = [], below = "") {
  for (const e of readdirSync(join(dir, below), { withFileTypes: true })) {
    const path = below ? `${below}/${e.name}` : e.name
    if (e.isDirectory()) e.name !== ".fermate" && allFiles(dir, out, path)
    else out.push(path)
  }
  return out
}
export const allText = (dir) => allFiles(dir).map((p) => readFileSync(join(dir, p), "utf8")).join("\n")

/** Lines of `wanted` that are nowhere. */
export function missing(dir, wanted) {
  const there = new Set(allText(dir).split(/\r?\n/).map((l) => l.replace(/ \^g-\w+$/, "").trim()))
  return wanted.filter((w) => !there.has(w))
}

export function node(script, args, opts = {}) {
  const p = spawn(process.execPath, ["--import", "tsx", join(here, script), ...args.map(String)], { stdio: ["pipe", "pipe", "inherit"], ...opts })
  p.text = ""
  p.stdout.on("data", (d) => (p.text += d))
  p.done = new Promise((r) => p.once("close", r))
  p.says = async (what) => {
    while (!p.text.includes(what)) {
      if (p.exitCode !== null) throw new Error(`${script} ended: ${p.text}`)
      await sleep(2)
    }
  }
  return p
}

/** Another Fermate program that has the lock. */
export async function hold(dir, ms) {
  const p = node("hold.mjs", [dir, ms])
  await p.says("held")
  return p
}

let port = 20_000 + Math.floor(Math.random() * 9000)
export async function serve(kind, tree, dir) {
  const own = ++port
  const root = resolve(tree)
  const exe = process.platform === "win32" ? ".exe" : ""
  const p =
    kind === "rust"
      ? spawn(join(root, `target/${process.env.PROFILE ?? "debug"}/fermate-server${exe}`), [], { env: { ...process.env, FERMATE_VAULT: dir, PORT: String(own) }, stdio: ["ignore", "pipe", "pipe"] })
      : spawn(process.execPath, ["--import", "tsx", "packages/cli/src/main.ts", "serve", "--vault", dir, "--port", String(own)], { cwd: root, stdio: ["ignore", "pipe", "pipe"] })
  const s = { kind, p, log: "", url: `http://127.0.0.1:${own}`, exit: undefined }
  p.stdout.on("data", (d) => (s.log += d))
  p.stderr.on("data", (d) => (s.log += d))
  p.once("exit", (code, signal) => (s.exit = `${code} ${signal}`))
  s.ask = async (method, path, body, init = {}) => {
    const start = performance.now()
    const isRaw = body instanceof Uint8Array
    const res = await fetch(s.url + path, { method, body: body === undefined ? undefined : isRaw ? body : JSON.stringify(body), headers: body === undefined || isRaw ? {} : { "Content-Type": "application/json" }, ...init })
    const text = await res.text()
    let data = text
    try {
      data = JSON.parse(text)
    } catch {}
    return { status: res.status, data, ms: Math.round(performance.now() - start) }
  }
  for (let i = 0; i < 600; i++) {
    if (s.exit) throw new Error(`server ended ${s.exit}: ${s.log}`)
    if (await s.ask("GET", "/api/files").then((r) => r.status === 200, () => false)) return s
    await sleep(100)
  }
  throw new Error(`server does not answer: ${s.log}`)
}
export const stop = async (s, signal = "SIGTERM") => {
  if (s.exit) return
  s.p.kill(signal)
  while (!s.exit) await sleep(10)
}
export const reviews = (dir) => {
  const file = join(dir, ".fermate/reviews.jsonl")
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []
}
export const say = (...a) => console.log(...a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))))
