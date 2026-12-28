import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { pathToFileURL } from "node:url"
import { Vault } from "@fermate/core/node"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { doctor } from "./doctor"
import { reviewTerminal } from "./review"

let dir: string
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "fermate-cli-"))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href
const fermate = (cwd: string, args: string[], vault?: string) => {
  const env = { ...process.env, FERMATE_VAULT: vault }
  if (vault === undefined) delete env.FERMATE_VAULT
  const r = spawnSync(process.execPath, ["--import", tsx, join(import.meta.dirname, "main.ts"), ...args], { cwd, encoding: "utf8", input: "", env })
  return { status: r.status, output: r.stdout + r.stderr }
}

it("does not serve other computers without a password", () => {
  vi.stubEnv("FERMATE_PASSWORD", "").stubEnv("FERMATE_SITE", "1")
  const { status, output } = fermate(dir, ["serve", "--host", "0.0.0.0", "--port", "0"], dir)
  vi.unstubAllEnvs()
  expect([status, output]).toEqual([1, "fermate: Set FERMATE_PASSWORD before serving on 0.0.0.0\n"])
})

it("fills only an empty vault with the demo", () => {
  const vault = join(dir, "vault")
  mkdirSync(vault)
  const demo = () => spawnSync(process.execPath, ["--import", tsx, join(import.meta.dirname, "../../../scripts/demo.ts"), vault, "--if-empty"], { encoding: "utf8" })
  writeFileSync(join(vault, "Mine.md"), "- a >> b ^g-aaaaaa\n")
  expect([demo().status, readdirSync(vault)]).toEqual([0, ["Mine.md"]])
  rmSync(join(vault, "Mine.md"))
  // The volume of a container is an empty folder that cannot be removed.
  chmodSync(dir, 0o555)
  const { stdout, stderr } = demo()
  chmodSync(dir, 0o755)
  expect([stdout, stderr]).toEqual([expect.stringContaining("Demo vault"), ""])
  expect(readFileSync(join(vault, ".fermate/reviews.jsonl"), "utf8")).toContain('"seed"')
  const inbox = join(vault, "Inbox.md")
  writeFileSync(inbox, "mine")
  demo()
  expect(readFileSync(inbox, "utf8")).toBe("mine")
})

describe("the vault of a command", () => {
  it("is for init the one that --vault or FERMATE_VAULT names", () => {
    const here = join(dir, "here")
    mkdirSync(here)
    const [a, b] = [join(dir, "a"), join(dir, "b")]
    fermate(here, ["init"], a)
    fermate(here, ["init", "--vault", b], a)
    expect([a, b].map((vault) => existsSync(join(vault, "Welcome.md")))).toEqual([true, true])
    expect(readdirSync(here)).toEqual([])
    expect(fermate(here, ["doctor"], join(dir, "gone")).output).toContain(`fermate init "${join(dir, "gone")}"`)
  })

  it("is not the current folder if ids would get into a project that is no vault", () => {
    const readme = join(dir, "README.md")
    writeFileSync(readme, "Call std::sort to sort.\n")
    for (const args of [["review"], ["mcp"], ["anki", "sync", "--url", "http://127.0.0.1:9"]]) {
      expect(fermate(dir, args)).toMatchObject({ status: 1, output: expect.stringContaining("is not a vault") })
    }
    expect(readdirSync(dir)).toEqual(["README.md"])
    expect(readFileSync(readme, "utf8")).toBe("Call std::sort to sort.\n")
    // A folder that was named is meant, also before its first use.
    expect(fermate(dir, ["review", "--vault", "."]).output).toContain("2 cards due")
    expect(fermate(dir, ["review"]).output).toContain("2 cards due")
  })
})

it("doctor reports the links that lead nowhere and only those", async () => {
  writeFileSync(join(dir, "Cell.md"), "# Cell\n")
  writeFileSync(
    join(dir, "A.md"),
    '---\nup: "[[Lost]]"\n---\n[[Cell]], [cell](Cell.md), [[Gone]] and [gone](Bio/Gone.md), [docs](https://example.org/README.md), [mail](mailto:a@example.org).\n\nWrite `[[Name]]` for a link.\n\n~~~\n[[Code]]\nx ^same\n~~~\n\nText ^same\n',
  )
  const vault = await Vault.open(dir)
  const findings = doctor(vault).filter((f) => f.level !== "info").map((f) => f.message)
  await vault.close()
  expect(findings).toEqual(["Broken link to Lost in A.md", "Broken link to Gone in A.md", "Broken link to Bio/Gone.md in A.md"])
})

describe("review", () => {
  /** Presses one key each time the review waits for one, and returns what it printed. */
  async function review(vault: Vault, keys: string, before?: (at: number) => Promise<unknown>): Promise<string> {
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} })
    const real = Object.getOwnPropertyDescriptor(process, "stdin")!
    Object.defineProperty(process, "stdin", { value: stdin, configurable: true })
    let output = ""
    let at = 0
    const log = vi.spyOn(console, "log").mockImplementation((line: string) => {
      output += `${line}\n`
      if (/space reveal|1 again/.test(line)) setImmediate(async () => {
        await before?.(at)
        stdin.emit("keypress", keys[at++] ?? "q", {})
      })
    })
    try {
      await reviewTerminal(vault)
    } finally {
      log.mockRestore()
      Object.defineProperty(process, "stdin", real)
    }
    return output
  }

  it("shows everything in angle brackets, and clozes of several lines in color", async () => {
    writeFileSync(join(dir, "A.md"), "- What is `List<String>`? >> a <T> type\n- It is {{a\n  b}}.\n")
    const vault = await Vault.open(dir)
    const output = await review(vault, " 4 4")
    await vault.close()
    expect(output).toContain("What is `List<String>`?")
    expect(output).toContain("a <T> type")
    expect(output).toContain("It is \x1b[38;5;202ma\nb\x1b[0m.")
    expect(output).not.toContain("<mark")
  })

  it("takes back its own reviews and no others", async () => {
    writeFileSync(join(dir, "A.md"), "- one >> 1 ^one\n- two >> 2 ^two\n- three >> 3 ^three\n")
    const vault = await Vault.open(dir)
    await vault.grade("one:f", 4)
    const output = await review(vault, "u 4uu")
    const reviewed = vault.cards().filter((c) => vault.state(c.key)).map((c) => c.key)
    await vault.close()
    expect(reviewed).toEqual(["one:f"])
    expect(output.match(/nothing to undo/g)).toHaveLength(2)
    expect(output).toContain("0 cards reviewed, 2 left.")
  })

  it("does not take back what another program reviewed in between", async () => {
    writeFileSync(join(dir, "A.md"), ["one", "two", "three", "four"].map((n) => `- ${n} >> x ^${n}\n`).join(""))
    const vault = await Vault.open(dir)
    const other = await Vault.open(dir)
    const output = await review(vault, " 4 4uu", async (at) => at === 2 && other.grade("four:f", 4))
    const reviewed = vault.cards().filter((c) => vault.state(c.key)).map((c) => c.key)
    await Promise.all([vault.close(), other.close()])
    expect(reviewed).toEqual(["one:f", "four:f"])
    expect(output.match(/nothing to undo/g)).toHaveLength(1)
  })
})
