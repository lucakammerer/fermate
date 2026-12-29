# Architecture

```
            Markdown vault (source of truth)                 .fermate/
   notes/*.md  course.md  *.pdf  attachments          index.db (cache)  reviews.jsonl  anki.json
        │                                                     │               │
        ▼                                                     ▼               ▼
 ┌───────────────────────────── packages/core ─────────────────────────────────────┐
 │ markdown.ts  lossless block parser, links, tags, frontmatter                    │
 │ cards.ts     RemNote card syntax → cards                                        │
 │ edit.ts      byte-preserving splices: block ids, block text                     │
 │ schedule.ts  ts-fsrs replay of the review log, undo, exam clamp                 │
 │ stats.ts     queue, stats, readiness, study plan          (all browser-safe)    │
 │ node/        Vault: SQLite FTS5 index, watcher, atomic writes, import plans     │
 └──────────────────────────────────────────────────────────────────────────────────┘
        ▲                ▲                 ▲                 ▲               ▲
  apps/server       packages/mcp     packages/anki    packages/importers  plugins/obsidian
  Hono REST + SSE   MCP tools        AnkiConnect,     RemNote, Logseq,    core only, no Node
  serves apps/web   stdio and /mcp   .apkg            Notion, Markdown
        ▲                ▲                 ▲                 ▲
        └──────────────── packages/cli (one esbuild bundle: fermate.js) ──────────┘
```

## Packages

| Path | Role |
| --- | --- |
| `packages/core` | Everything about Markdown, cards and scheduling. The main entry is pure TypeScript and runs in the browser and in Obsidian. `@fermate/core/node` adds the `Vault` service. |
| `apps/server` | Hono app: REST API, server-sent events, `/mcp`, AI card suggestions, static web app, and the public demo. |
| `apps/web` | React 19, Vite, CodeMirror 6, KaTeX, pdf.js. See [design](design.md). `site/` is the website: plain HTML, CSS and a little TypeScript with the card parser, the planner and the scheduler of the core. |
| `packages/mcp` | `createMcpServer(vault)` with ten tools, stdio and stateless HTTP transports. |
| `packages/anki` | AnkiConnect sync, `.apkg` export and import, a mock AnkiConnect server for tests. |
| `packages/importers` | Folder or zip in, `ImportPlan` out. |
| `packages/cli` | `fermate` command. Bundles every package and the web build into `dist/`. |
| `plugins/obsidian` | Status bar due count, review modal, card highlighting. |
| `crates/*` | Port of the packages above to Rust, in progress. Both sides get the same input in the tests. The image runs the TypeScript server. |

## Two ways to run

- `fermate serve`, and the image by default: the app on `/` with one vault. Beyond this computer only with a password.
- The image with `FERMATE_DEMO=1`: the website on `/`, the app on `/demo/` with German notes and on `/en/demo/` with English ones. All visitors read the same sample made from the folder of the language in `demo/`; it is made when somebody asks for it for the first time on a day. The first change makes a copy, bound to a cookie for this address and deleted 60 minutes later, with limits on size, number and the requests of one address. MCP, card suggestions and Anki are off. This mode never opens a configured vault.

**Limits of the demo.** They are in `LIMITS` in `apps/server/src/demo.ts` and chosen for a container with 512 MB. They count for both languages together. At most 200 copies exist, 20 of them with an open database. The others wait on the disk, 1 GB for all and 20 MB for each. They are in the temporary folder, which must not be a tmpfs, as that counts for the memory of the container. A note is refused if its index or the cards of the copy could take more than 3 MB, however small the note is. The website checks for `data-demo` on the page in its frame and shows its own text when the demo is full.

## Data flow

**Starting.** The TypeScript server puts the answers of the first API calls into the page, so the first picture is the finished one. `startUrls` in `packages/core/src/start.ts` says which answers a page needs. The Rust server does not do this yet. Without the answers the app asks the API and shows its first picture a little later.

**Reading.** `Vault.open` walks the vault (skipping dot folders and `node_modules`), reparses files whose mtime or size changed, and stores files, block ids, links, tags, cards and an FTS5 table in `.fermate/index.db`. Only the user who made this file can read it, as it has the text of private notes. Every other user of the same folder gets an `index-<user id>.db` with the notes that they may read. Courses come from `course.md` frontmatter. The review log is read incrementally from the last byte offset and replayed through FSRS into an in-memory map of card states.

**Writing.** All note writes go through `Vault.edit` or `Vault.write`: a re-read of the current file, a splice or a hash check, `atomicWrite` (temp file in the same folder with the permissions of the note, fsync, a last look whether the note is still the same and nobody is writing it, rename, a look at the file that was replaced) or for a new file `writeNew` (a hard link in place of the rename, which never replaces a file), an fsync of the folder and the update of the index. All of it happens under the lock of `lock.db`, so the server, the CLI and the MCP server never overwrite each other. The lock of `turn.db` decides who is next. While a server waits for another program it still answers everything that only reads. Its own writes wait in line and look for their place in the vault only once they have the lock. Both files are always empty, so a folder sync has no reason to replace them. When it replaces `index.db`, the next write notices and opens the new one. Every write emits an event. A rename changes the links first and moves the note or the whole folder last, so one that was killed can be repeated. A folder in `.trash/` can be used by the same users as its original. Nothing re-serializes a whole file, so bytes outside the edited block never change.

**Watching.** chokidar watches the vault. Edits of other programs (Obsidian, an editor, git, `fermate mcp`) reindex the file and are pushed to browsers over `/api/events`. The editor reloads a clean document or offers a conflict choice when you have unsaved changes. Appends to `reviews.jsonl` from other processes (a second server, `fermate mcp`, the Obsidian plugin) are picked up the same way, and so are the conflict copies a folder sync leaves next to it.

**Typing.** `apps/web/src/lib/drafts.ts` owns the text of every open note, the editors only show it. It has one queue for saves, renames and looks at the disk, so a note never conflicts with its own save. After a rename the note is read again, as its own links can have changed. Text that is not saved outlives its editor: it is sent again until there is an answer, a page that closes puts it into `localStorage`, and the next page goes on with it once the first one is gone. Every save has a number, and the server remembers the last one of each note of a page. So a save that arrived is not made again when only its answer was lost, whatever another program wrote since. A note that moves takes its text along, found by the hash of its last saved version when another program moved it.

**Reviewing.** `dueQueue` returns overdue cards by due date, then new cards (per course limit, raised by exam mode), then cards due later today. Grading a card without an id first inserts `^g-xxxxxx` into its line, then appends the review under the same lock and flushes the log to the disk before it answers. Undo appends a tombstone. The browser keeps an answer in `localStorage` until the server has it, and one that was taken back until the server knows that. The next page sends those of a page that is gone. An answer has an id, so it counts once, and says how long ago it was given.

## Invariants

- The Markdown files and `reviews.jsonl` with its conflict copies are the only state that matters. `index.db` can be deleted at any time, `lock.db` and `turn.db` while no Fermate program runs, and a damaged `index.db` is deleted when the vault opens or a search or write fails because of it.
- `anki.json` remembers what the last Anki sync saw. Without it the next sync finds the notes again, by their `Key` field or, for notes that were made in Anki, by the id in the vault that is made from their number. It cannot tell which side changed since, so sync before you delete it: where the texts differ, the one from Fermate replaces the one in Anki, and the sync prints what was replaced. Only notes of another note type than Fermate keep the text that they have in Anki. Cards deleted in Fermate since the last sync stay in Anki, and notes from Anki whose line was deleted in the vault can come back to the inbox.
- Opening, indexing or serving a vault never modifies a note.
- Untouched files and untouched parts of edited files are byte-exact (tested on the demo vault, which includes CRLF line endings, tabs and a file without a trailing newline).
- Importers never overwrite: identical files are skipped, others get an `(imported)` suffix.

## Tests

`pnpm test` runs Vitest over every package. The tests target failure modes that matter: lossless parsing and minimal splices, concurrent block updates and stale-hash conflicts, parallel grades, watcher pickup of external edits and log appends, undo, exam clamping, all MCP tools through the SDK client over memory and HTTP, a two-way Anki sync against a mock AnkiConnect that must be a no-op the second time, `.apkg` round trips, every importer and the Obsidian plugin against a mocked Obsidian API.

Browser checks need a running server and Chromium, or another one with `BROWSER=firefox` or `BROWSER=webkit`, and are scripts: `pnpm e2e <vault>` goes through writing, reviews, undo, saving, edits of other programs, search, courses, a phone by touch and an empty vault, `scripts/e2e-save.mjs` loses connections, tabs and the browser, and `scripts/e2e-keys.mjs` goes through what keys do in lists, links and pictures. `pnpm screenshots` takes the pictures of the README and the website.
