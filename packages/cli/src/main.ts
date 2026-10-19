import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { cardMarkdown, serveStdio } from "@gyrus/mcp"
import { AI_MODEL, aiAvailable, generateCards, startServer } from "@gyrus/server"
import { Command } from "commander"
import { doctor } from "./doctor"
import { reviewTerminal } from "./review"
import { openVault, vaultPath } from "./vault"

const here = dirname(fileURLToPath(import.meta.url))
const program = new Command("gyrus").description("Local-first notes, flashcards and study planning on plain Markdown").version("0.1.0")
const vaultOpt = (cmd: Command) => cmd.option("-v, --vault <dir>", "vault directory (default: $GYRUS_VAULT or cwd)")

program
  .command("init [dir]")
  .description("create a new vault")
  .action((dir = ".") => {
    const root = vaultPath(dir)
    mkdirSync(join(root, ".gyrus"), { recursive: true })
    const welcome = join(root, "Welcome.md")
    if (!existsSync(welcome)) {
      writeFileSync(
        welcome,
        "# Welcome\n\nWrite notes in Markdown. Turn any line into a flashcard:\n\n- Question >> Answer\n- Term :: Definition\n- The capital of France is {{Paris}}.\n",
      )
    }
    console.log(`Vault ready at ${root}`)
  })

vaultOpt(program.command("serve"))
  .description("run the web app and API")
  .option("-p, --port <port>", "port", "4747")
  .option("-H, --host <host>", "host", "127.0.0.1")
  .action(async (o: { vault?: string; port: string; host: string }) => {
    const vault = await openVault(o.vault, true)
    const webDir = process.env.GYRUS_WEB_DIR ?? [join(here, "web"), join(here, "../../../apps/web/dist")].find((d) => existsSync(d))
    await startServer({ vault, webDir, port: Number(o.port), hostname: o.host })
    console.log(`Gyrus on http://${o.host}:${o.port} (vault ${vault.root})`)
  })

vaultOpt(program.command("doctor"))
  .description("check the vault for problems")
  .action(async (o: { vault?: string }) => {
    const vault = await openVault(o.vault)
    const findings = doctor(vault)
    for (const f of findings) console.log(`${f.level.padEnd(5)} ${f.message}`)
    await vault.close()
    if (findings.some((f) => f.level === "error")) process.exitCode = 1
  })

vaultOpt(program.command("mcp"))
  .description("run the MCP server on stdio for Claude Code, Codex or Claude Desktop")
  .action(async (o: { vault?: string }) => {
    const vault = await openVault(o.vault, true)
    await serveStdio(vault)
  })

vaultOpt(program.command("review"))
  .description("review due cards in the terminal")
  .option("-c, --course <id>", "only cards of this course (folder name)")
  .action(async (o: { vault?: string; course?: string }) => {
    const vault = await openVault(o.vault)
    await reviewTerminal(vault, o.course)
    await vault.close()
  })

const cards = program.command("cards").description("flashcard helpers")
vaultOpt(cards.command("generate <note>"))
  .description(`suggest flashcards for a note with ${AI_MODEL} (needs ANTHROPIC_API_KEY)`)
  .option("-n, --max <n>", "maximum number of cards", "12")
  .option("--apply", "append the cards to the note instead of printing them")
  .action(async (note: string, o: { vault?: string; max: string; apply?: boolean }) => {
    if (!aiAvailable()) throw new Error("Set ANTHROPIC_API_KEY to generate cards")
    const vault = await openVault(o.vault)
    const path = vault.resolve(note) ?? note
    const generated = await generateCards(vault.read(path).content, { max: Number(o.max) })
    const md = generated.map((c) => cardMarkdown(c)).join("\n")
    if (o.apply) {
      await vault.append(path, md)
      console.log(`Added ${generated.length} cards to ${path}`)
    } else console.log(md)
    await vault.close()
  })

await program.parseAsync()
