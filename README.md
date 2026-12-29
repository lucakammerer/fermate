<img src="apps/web/public/icon.svg" width="72" height="72" alt="" />

# Fermate

Notes with built-in flashcards, planned until your exam. You write in plain Markdown files, turn a line into a card with `>>`, and Fermate puts every review before the exam date. Runs on your own computer or server.

![The page Today: due reviews and the exams ahead](docs/today.png)

Website and demo: https://fermate.lucakammerer.de/en

## Start

You need Docker.

```sh
docker run -d --name fermate -p 127.0.0.1:4747:4747 \
  -v ~/Notizen:/vault \
  -e FERMATE_PASSWORD=dein-passwort \
  ghcr.io/lucakammerer/fermate
```

Open http://localhost:4747 and log in with any name and your password. Your notes are the files in `~/Notizen`; the folder is made if it does not exist. To run it with a domain, see [self-hosting](docs/self-hosting.md).

Without Docker, with Node 22.18 or newer and pnpm:

```sh
pnpm install
pnpm build
node packages/cli/dist/fermate.js init ~/Notizen
node packages/cli/dist/fermate.js serve --vault ~/Notizen
```

## What works

- **Notes** in a folder that you own: wikilinks, embeds, tags, tables, formulas, code, pictures and PDFs. Obsidian and every other editor can open them. Fermate changes only what you edit. The one addition is a short id at the end of a card's line when you first review it.
- **Cards** in the notes: question and answer, term and definition, cloze, lists. See [card syntax](docs/card-syntax.md).
- **Planning** with FSRS. A folder with an exam date is a course: all reviews come before the exam, and new cards at a pace that gets you through in time.
- **PDFs**: mark text and turn it into a note or a card.
- **Anki**: two-way sync through AnkiConnect, `.apkg` import and export with the review history.
- **Import** from RemNote, Logseq, Notion and Markdown folders. It shows a plan first and never overwrites.
- **Agents**: an MCP server to search, write cards and quiz you. See [agents](docs/agents.md).
- **Obsidian plugin** that shares the same review history.

German and English, light and dark, on the phone in the browser.

## What does not work yet

- No accounts. One server has one folder and one password.
- No sync of its own and no offline editing. Use any folder sync for the files.
- No app in the app stores.
- The Obsidian plugin is not in the plugin directory. In Obsidian itself it was only tried on Linux, not on a Mac, Windows or a phone.
- RemNote's JSON backup is imported as far as its format is known.

## Commands

`fermate` stands for `node packages/cli/dist/fermate.js`. `--help` shows the options.

| Command | |
| --- | --- |
| `fermate serve` | the app, its API and `/mcp` |
| `fermate mcp` | MCP server on stdio |
| `fermate review` | review in the terminal |
| `fermate import <kind> <source>` | dry run, `--apply` writes |
| `fermate export apkg <file>` | Anki package |
| `fermate anki sync` | two-way sync with a running Anki |
| `fermate cards generate <note>` | card suggestions, needs `ANTHROPIC_API_KEY` |
| `fermate doctor` | finds broken links and duplicate ids |

## Structure

`packages/core` reads notes and plans cards. `apps/server`, `apps/web` and `packages/cli` are the app around it, `packages/mcp`, `packages/anki`, `packages/importers` and `plugins/obsidian` its connections. `crates` is a port to Rust in progress; the image runs the TypeScript server. More in [architecture](docs/architecture.md).

```sh
pnpm demo                                       # sample notes in .run/demo-vault
pnpm dev                                        # app on 5173, API on 4748
pnpm typecheck && pnpm lint && pnpm test
```

[Contributing](CONTRIBUTING.md), [security](SECURITY.md), [changes](CHANGELOG.md), [credits](CREDITS.md). MIT license.
