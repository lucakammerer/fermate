import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import type { Server } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { ANKI_NAMES, exportApkg, importApkg, syncAnki } from "@fermate/anki"
import { APP_NAME } from "@fermate/core"
import { setting, vaultDir } from "@fermate/core/node"
import { IMPORTERS, readSource } from "@fermate/importers"
import { addCards, cardMarkdown, serveStdio } from "@fermate/mcp"
import { AI_MODEL, aiAvailable, generateCards, startDemo, startServer } from "@fermate/server"
import { Command } from "commander"
import { doctor } from "./doctor"
import { runPlan } from "./importing"
import { reviewTerminal } from "./review"
import { openVault, vaultPath } from "./vault"

const here = dirname(fileURLToPath(import.meta.url))
const program = new Command("fermate").description("Local-first notes, flashcards and study planning on plain Markdown").version("0.1.0")
const vaultOpt = (cmd: Command) => cmd.option("-v, --vault <dir>", "vault directory (default: $FERMATE_VAULT or cwd)")

vaultOpt(program.command("init [dir]"))
  .description("create a new vault")
  .action((dir: string | undefined, o: { vault?: string }) => {
    const root = vaultPath(dir ?? o.vault)
    mkdirSync(vaultDir(root), { recursive: true })
    const welcome = join(root, "Welcome.md")
    if (!lstatSync(welcome, { throwIfNoEntry: false })) {
      writeFileSync(
        welcome,
        [
          "# Welcome",
          "",
          "Notes are plain Markdown files in this folder. Any list item with card syntax becomes a flashcard:",
          "",
          "```markdown",
          "- Question >> Answer",
          "- Word <> Translation",
          "- Term :: Definition",
          "- Paris is the capital of {{France}}.",
          "- A question with a list answer >>>",
          "  - first point",
          "  - second point",
          "```",
          "",
          "Type / in the editor for every block and card type, [[ to link a note and (( to reference a block.",
          "",
          "Your first card, it shows up under Review:",
          "",
          "- The capital of Australia >> Canberra",
          "",
        ].join("\n"),
      )
    }
    console.log(`Vault ready at ${root}`)
  })

vaultOpt(program.command("serve"))
  .description("run the web app and API, or with FERMATE_DEMO=1 the website and a demo without a vault")
  .option("-p, --port <port>", "port", "4747")
  .option("-H, --host <host>", "host", "127.0.0.1")
  .action(async (o: { vault?: string; port: string; host: string }) => {
    const webDir = setting("WEB_DIR") ?? [join(here, "web"), join(here, "../../../apps/web/dist")].find((d) => existsSync(d))
    const address = { port: Number(o.port), hostname: o.host }
    const stopOn = (server: Server, close: () => Promise<void>) => {
      const stop = async () => {
        server.close()
        server.closeAllConnections()
        await close()
        process.exit(0)
      }
      process.once("SIGTERM", stop).once("SIGINT", stop)
    }
    // No vault is opened here, whatever the other settings say. The older names of settings do not start it.
    if (!["", "0"].includes(process.env.FERMATE_DEMO ?? "")) {
      if (!webDir) throw new Error("The web app is not built")
      const source = [join(here, "demo"), join(here, "../../../demo")].find((d) => existsSync(d))!
      const { server, close } = await startDemo({ webDir, source, dir: join(tmpdir(), `fermate-demo-${o.port}`), ...address })
      stopOn(server, close)
      console.log(`Website and demo of ${APP_NAME} on http://${o.host}:${o.port}`)
      return
    }
    if (!["127.0.0.1", "localhost", "::1"].includes(o.host) && !setting("PASSWORD")) throw new Error(`Set FERMATE_PASSWORD before serving on ${o.host}`)
    const vault = await openVault(o.vault, { watch: true })
    stopOn(await startServer({ vault, webDir, ...address }), () => vault.close())
    console.log(`${APP_NAME} on http://${o.host}:${o.port} (vault ${vault.root})`)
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
    const vault = await openVault(o.vault, { watch: true, addsIds: true })
    await serveStdio(vault)
    process.stdin.once("end", () => vault.close())
  })

vaultOpt(program.command("review"))
  .description("review due cards in the terminal")
  .option("-c, --course <id>", "only cards of this course (folder name)")
  .action(async (o: { vault?: string; course?: string }) => {
    const vault = await openVault(o.vault, { addsIds: true })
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
    const vault = await openVault(o.vault, { addsIds: o.apply })
    const path = vault.resolve(note) ?? note
    const generated = await generateCards(vault.read(path).content, { max: Number(o.max) })
    if (o.apply) {
      if (generated.length) await addCards(vault, path, generated)
      console.log(`Added ${generated.length} cards to ${path}`)
    } else console.log(generated.map((c) => cardMarkdown(c)).join("\n"))
    await vault.close()
  })

vaultOpt(program.command("import <kind> <source>"))
  .description("import notes and cards (kind: remnote, logseq, notion, markdown, apkg) from a folder or .zip. Shows a dry run unless --apply is given; never overwrites files")
  .option("--apply", "write the files")
  .option("--into <folder>", "target folder inside the vault")
  .action(async (kind: string, source: string, o: { vault?: string; apply?: boolean; into?: string }) => {
    const vault = await openVault(o.vault)
    const plans: Record<string, () => ReturnType<typeof importApkg>> = {
      apkg: () => importApkg(new Uint8Array(readFileSync(source)), { folder: o.into ?? "Anki", log: vault.reviewEntries() }),
      ...Object.fromEntries(Object.entries(IMPORTERS).map(([k, fn]) => [k, () => fn(readSource(source), o.into)])),
    }
    const make = plans[kind]
    if (!make) throw new Error(`Unknown import kind "${kind}". Use one of: ${Object.keys(plans).join(", ")}`)
    await runPlan(vault, make(), !!o.apply)
    await vault.close()
  })

const exp = program.command("export").description("export cards")
vaultOpt(exp.command("apkg <file>"))
  .description("write an Anki package with all cards and their review history")
  .option("-c, --course <id>", "only one course (folder name)")
  .option("-d, --deck <name>", `root deck name (default: ${ANKI_NAMES[0]})`)
  .action(async (file: string, o: { vault?: string; course?: string; deck?: string }) => {
    const vault = await openVault(o.vault)
    const bytes = exportApkg(vault, { course: o.course, deck: o.deck })
    writeFileSync(file, bytes)
    console.log(`Wrote ${file}`)
    await vault.close()
  })

const anki = program.command("anki").description("Anki integration")
vaultOpt(anki.command("sync"))
  .description("two-way sync with Anki through AnkiConnect (Anki must be running)")
  .option("-u, --url <url>", "AnkiConnect URL", "http://127.0.0.1:8765")
  .option("-d, --deck <name>", `root deck name (default: ${ANKI_NAMES[0]})`)
  .action(async (o: { vault?: string; url: string; deck?: string }) => {
    const vault = await openVault(o.vault, { addsIds: true })
    const r = await syncAnki(vault, { url: o.url, deck: o.deck })
    console.log(
      `Pushed ${r.added} new and ${r.updated} changed notes, deleted ${r.deleted}. Pulled ${r.pulledEdits} edits, ${r.pulledNotes} new notes and ${r.pulledReviews} reviews. Updated ${r.dueUpdates} due dates.`,
    )
    for (const c of r.conflicts) console.log(`conflict ${c.key}: the texts differ, the one in the vault counts. In Anki it was: ${c.front} | ${c.back}`)
    for (const s of r.skipped) console.log(`skipped  ${s}`)
    await vault.close()
  })

await program.parseAsync().catch((e: Error) => {
  console.error(`fermate: ${e.message}`)
  process.exitCode = 1
})
