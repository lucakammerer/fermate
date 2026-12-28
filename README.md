# Gyrus

Local-first notes, flashcards and study planning on plain Markdown. An open-source replacement for RemNote that keeps your notes in a folder you own, works next to Obsidian, and lets agents study with you.

![Today: cards that wait, exams, notes to go on with](docs/screenshots/today-desktop-light.jpg)

![A note next to its PDF](docs/screenshots/note-and-pdf-desktop-light.jpg)

- **Markdown is the database.** Notes are `.md` files with wikilinks, embeds, tags, `^block-ids` and frontmatter, readable by Obsidian and every editor. Files you do not edit are never rewritten, down to the byte.
- **RemNote cards in your notes.** `Question >> Answer`, `Term :: Definition`, `{{cloze}}`, multi-line and list answers. See [card syntax](docs/card-syntax.md).
- **FSRS scheduling with exam mode.** A folder with a `course.md` is a course. Give it an exam date and every review lands before the exam, with new cards paced so you finish in time.
- **An outliner for real note taking.** Live-preview Markdown editor with a `/` insert menu, `[[` links with aliases, `((` block references, embeds of notes, sections and blocks, hover previews, zoom into any block, drag and drop of blocks, folding, tables, `==highlights==`, code highlighting, KaTeX, image paste and drop, task boxes, daily notes with templates, tags, backlinks with unlinked mentions, an outline, pinned notes, a side pane, rename and move with link updates, and a full-text search page.
- **A calm study app.** Today shows what waits and how the exams stand. Tabs like in a browser, a note next to its PDF, Cmd+K to find notes, cards and commands, reviews with the keyboard (Space, 1 to 4, U undo, E edit) or a finger, marks in a PDF that become notes or cards, and a study plan up to the exam. English and German, light and dark, installable as a PWA, live updates when files change on disk.
- **Agents welcome.** An MCP server (stdio and HTTP) lets Claude Code, Codex or Claude Desktop search, write cards and quiz you. See [agents](docs/agents.md).
- **Bring your stuff, take it with you.** Two-way AnkiConnect sync, `.apkg` import and export, importers for RemNote, Logseq, Notion and Markdown folders, and an Obsidian plugin that shares the same review log.

## Quick start

Requires Node 22.13 or newer and pnpm.

```sh
pnpm install
pnpm build
node packages/cli/dist/gyrus.js init ~/Notes
node packages/cli/dist/gyrus.js serve --vault ~/Notes        # http://127.0.0.1:4747
```

`cd packages/cli && pnpm link --global` puts `gyrus` on your PATH.

To try it with the demo vault (two courses, about 80 cards, an exam three weeks out and six weeks of review history):

```sh
pnpm demo                                                   # copies demo-vault to .run/demo-vault
node packages/cli/dist/gyrus.js serve --vault .run/demo-vault
```

### Docker

```sh
GYRUS_VAULT_DIR=~/Notes GYRUS_PASSWORD=change-me docker compose up -d
```

The container serves on 127.0.0.1:4747 and keeps the vault in the mounted folder. On Linux, make this folder first and give it to user id 1000, which the server runs as; Docker would make it for root. Every route except `/api/health` asks for user `gyrus` and `GYRUS_PASSWORD`; the server refuses to listen beyond localhost without it. Set `GYRUS_TOKEN` to use a bearer token on `/mcp` instead and `ANTHROPIC_API_KEY` to enable card suggestions. On a PaaS, build from the Dockerfile, expose port 4747, set `GYRUS_PASSWORD` and mount a persistent volume at `/vault`.

## CLI

| Command | |
| --- | --- |
| `gyrus init [dir]` | create a vault |
| `gyrus serve [-p 4747] [-H host]` | web app, API and `/mcp` |
| `gyrus mcp` | MCP server on stdio |
| `gyrus review [-c course]` | review in the terminal |
| `gyrus import <remnote\|logseq\|notion\|markdown\|apkg> <folder or file> [--apply] [--into dir]` | dry run first, never overwrites |
| `gyrus export apkg <file> [-c course]` | Anki package with review history |
| `gyrus anki sync [-u url] [-d deck]` | two-way sync with a running Anki |
| `gyrus cards generate <note> [--apply]` | card suggestions with `claude-sonnet-5-5` |
| `gyrus doctor` | duplicate ids, broken links, orphaned reviews |

Every command takes `--vault <dir>` or reads `GYRUS_VAULT`, defaulting to the current folder. `review`, `mcp`, `anki sync` and `cards generate --apply` write card ids into notes, so they take the current folder only if it has a `.gyrus`, which `gyrus init` makes.

## Obsidian plugin

```sh
pnpm --filter @gyrus/obsidian build
mkdir -p ~/Notes/.obsidian/plugins/gyrus
cp plugins/obsidian/{main.js,manifest.json,styles.css} ~/Notes/.obsidian/plugins/gyrus/
```

Enable "Gyrus" under Community plugins. It shows the due count in the status bar, reviews in a modal with the same keys, and highlights card delimiters and clozes. Reviews go to the same `.gyrus/reviews.jsonl` as the web app.

## Anki

With Anki running and AnkiConnect installed, `gyrus anki sync` pushes every card into `Gyrus::<course>` decks, pulls edits to simple cards back into your notes, imports reviews you did in Anki (for example on your phone) and pushes the FSRS due dates back. Notes you create in the Gyrus decks in Anki land in `Anki Inbox.md`. Running it twice in a row changes nothing. If a card changed on both sides, the text from Gyrus counts and the sync prints the other one.

## Development

```sh
pnpm demo && pnpm dev   # API on 4748 with .run/demo-vault, Vite on 5173
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm e2e .run/demo-vault        # with a server on 4747
pnpm screenshots                # writes docs/screenshots
```

Read [architecture](docs/architecture.md), [decisions](docs/DECISIONS.md) and [AGENTS.md](AGENTS.md) before changing things.

## License

MIT
