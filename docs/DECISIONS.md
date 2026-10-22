# Decisions

Short log of choices made while building Gyrus unattended. Newest last within each milestone.

## Milestone 1: Core

- **TypeScript 6.0, not 7.** typescript-eslint supports TypeScript below 6.1 only. Packages export their `src/*.ts` directly and are type checked with `tsc --noEmit`; only deliverables (web app, CLI bundle, Obsidian plugin) are built.
- **`node:sqlite` instead of better-sqlite3.** Node 22.13+ ships SQLite 3.5x with FTS5, so there is no native build step, which keeps installs, Docker images and disk usage small.
- **The index is a cache.** `.gyrus/index.db` can be deleted at any time and is rebuilt from the Markdown files and `.gyrus/reviews.jsonl`. A schema version bump simply drops and rebuilds it. Reviews are mirrored into SQLite for queries, but the JSONL log is the source of truth.
- **Lossless block segmentation.** The parser splits a file into blocks that cover every byte, and every write is a splice on the original text. Gyrus never re-serializes a file from a tree, so untouched files and untouched regions stay byte-exact, including CRLF line endings, tabs and missing trailing newlines.
- **Card ids are written lazily.** A new card has a temporary key derived from a hash of its path and block source. The `^g-xxxxxx` id is inserted only when the card is first reviewed, synced or created by an agent. Opening, indexing or serving a vault never modifies a note.
- **Card state is a replay.** Scheduling state is computed by replaying the review log through ts-fsrs. Undo appends a tombstone (`{"undo": "<review id>"}`) instead of rewriting the log, which keeps the log append-only and safe for several writers (web, MCP stdio, Obsidian plugin).
- **Cloze beats delimiters.** A block containing `{{cloze}}` produces cloze cards only. Each `{{...}}` is its own card unless Anki-style `{{c1::...}}` groups them.
- **`::` is always a concept card.** This collides with Dataview inline fields. RemNote compatibility wins; delimiters inside code, math, links and wikilinks are ignored.
- **Courses are folders.** A folder with a `course.md` is a course; its frontmatter holds `exam`, `exam_mode`, `retention` and `new_per_day`. Exam mode defaults to on when an exam date is set.
- **Exam mode.** The daily new card limit (`new_per_day`, default 20) is raised when needed so that all new cards are introduced two days before the exam; it is never lowered, so a distant exam does not throttle learning. In addition, and any interval that would end after the day before the exam is clamped to that day. Within 36 hours of the exam no clamping happens, otherwise the last review would loop.
- **Conflict-safe writes.** Writes go to a temp file in the same directory, are fsynced and renamed into place. A per-file mutex serializes writers in one process, and full-file writes carry the hash they were based on and fail with 409 on mismatch. Block updates re-read the file and splice by block id, so concurrent edits to different blocks never conflict.
- **Wikilinks resolve like Obsidian.** Exact path first, then the basename match closest to the linking note's folder, then the shortest path.

## Milestone 2: Web

- **Small client stack.** React 19, wouter for routing and plain hooks for state. The vault context refetches on server-sent events instead of keeping a client cache in sync.
- **Live preview as decorations.** Markup (heading marks, emphasis, wikilink brackets, block ids, cloze braces, inline math) is hidden only on lines without the cursor, so the source stays editable and every keystroke maps to Markdown. Bullets are always drawn as squares; card lines get a signal square, delimiters and clozes are signal colored, and each card line shows its schedule (new, due, in 4 days).
- **Outliner on plain lists.** Tab and Shift+Tab move an item with its children, Alt+Up/Down swap siblings, clicking a bullet folds its subtree. Indentation follows the file (tabs if the file uses tabs, otherwise two spaces).
- **Hand-written PWA.** A 40-line service worker caches the app shell and hashed assets and never touches `/api`. vite-plugin-pwa and Workbox would add a large dependency tree for no extra benefit here.
- **PDF highlights are Markdown.** Highlights go to `<name> highlights.md` next to the PDF as list items with `[[name.pdf#page=N]]` links; a highlight can become a `>>` card directly. No separate annotation store.
- **Readiness and retention.** Exam readiness is the mean predicted recall on exam day over all course cards, with unseen cards counted as zero. Retention is the pass rate of reviews of mature cards over the last 30 days.
- **Queue badge.** The sidebar shows today's queue (due reviews plus paced new cards), not the raw new count.
- **Charts follow the homepage.** Neutral bars with today in signal, heatmap intensity as signal mixed into the wash color. No gradients, shadows or rounded corners.
- **Review actions are serialized.** Grades and undo run through one promise chain, so a fast `3` then `U` never drops the undo.
- **Browser checks are scripts.** `scripts/e2e.mjs` (review keys, undo, autosave, live external edit, Cmd+K) and `scripts/screenshots.mjs` need a running server and Chromium, so they are not part of `pnpm test`.

## Milestone 3: Agents

- **One tool set, two transports.** `createMcpServer(vault)` is shared by stdio (`gyrus mcp`) and HTTP (`/mcp` on the web server). HTTP is stateless: every request gets a fresh server and a web-standard streamable transport with JSON responses, which fits Hono without Node request adapters.
- **Agent-created cards get ids immediately.** `create_cards` writes `^g-xxxxxx` ids so the returned keys stay valid; lazy ids (milestone 1) only apply to cards a human typed.
- **`quiz` hides the answer.** The agent asks the user, then calls `grade_card`. `reveal: true` returns the answer when the agent should judge a free-form reply.
- **Trimmed `stats` for agents.** The MCP `stats` tool returns 30 days of activity and a 14 day forecast instead of the full year, to save tokens.
- **Optional bearer token.** `GYRUS_TOKEN` protects `/mcp` when the server is exposed beyond localhost. The default bind address is 127.0.0.1.
- **AI card generation lives in the server package.** `generateCards` uses `@anthropic-ai/sdk` structured outputs (`messages.parse` with a Zod schema) on `claude-sonnet-5-5` at medium effort, and checks for a refusal stop reason. It runs only when `ANTHROPIC_API_KEY` is set and the user asks, and suggestions are shown for confirmation before anything is written. Server-side model fallbacks are not enabled because a declined request simply returns no cards.
- **CLI commands arrive with their milestone.** `import`, `export apkg` and `anki sync` are added in milestones 4 and 5 together with the code they call.

## Milestone 4: Anki

- **Gyrus owns existence and schedule.** Every directional card becomes one note of a dedicated `Gyrus` note type (Front, Back, Key, Source) in `Gyrus::<course>` decks. Cards deleted in Gyrus are deleted in Anki; notes deleted in Anki come back on the next sync. Reviews done in Anki are imported into `reviews.jsonl` (ids `anki-<revlog id>`), replayed through FSRS, and the resulting due dates are pushed back with `setDueDate`. Anki's own scheduler never decides anything.
- **Edits flow both ways where it is unambiguous.** An Anki edit to a single-line forward card (`>>`, `::`) is written back into the Markdown block. Other card shapes (clozes, multi-line, reverse sides) are reported as skipped. If both sides changed since the last sync, Gyrus wins and the conflict is reported.
- **Notes created in Anki land in `Anki Inbox.md`.** Any unknown note in the Gyrus deck tree becomes a `>>` card with a stable id derived from the Anki note id.
- **Idempotency by state, not by luck.** `.gyrus/anki.json` stores for each card key the note id, a hash of what was sent, the field values last seen and the last pushed due date. A sync only issues mutating AnkiConnect calls for differences, so a second sync makes zero writes in Anki and in the vault. The test drives a mock AnkiConnect server and asserts exactly that.
- **`.apkg` uses the legacy schema 11 collection.** It is written with `node:sqlite` and zipped with fflate, which every Anki version imports. Review history is exported as revlog rows and imported back as reviews. The newer zstd-compressed `collection.anki21b` format is detected and rejected with instructions to export with "Support older Anki versions".
- **Imports are plans.** `importApkg` returns an `ImportPlan` (files, reviews, warnings) that the CLI prints as a dry run. Applying it never overwrites: identical files are skipped, different ones are written next to the original as `name (imported).md`.

## Milestone 5: Importers

- **Every importer is a pure function from files to a plan.** Sources are a folder or a `.zip` (a single wrapping folder is unwrapped). The CLI always prints the plan first; `--apply` writes it through the same never-overwrite logic as the Anki import, into a folder named after the source (`RemNote/`, `Logseq/`, `Notion/`, `Imported/`) unless `--into` says otherwise.
- **RemNote.** Markdown exports already use RemNote's card syntax and are copied with `#[[tags]]` normalized. TXT card exports (the format RemNote imports and the `remnote-flashcards` skill produces) become list items, so `>>`, `<>`, `>>>` and indented answers work as is. The JSON backup is supported best effort: top-level rems with children become notes, rems with a back side become `>>` cards, references become wikilinks.
- **Logseq.** `pages/a___b.md` and `a%2Fb.md` become `a/b.md`, journals become `Journal/YYYY-MM-DD.md`. Page properties become frontmatter, `id::` becomes a `^lq-...` block id so `((uuid))` refs and embeds turn into `[[Page#^id]]`, `#card` blocks become `>>>` cards with their children as the answer, `{{cloze x}}` becomes `{{x}}`, TODO and DONE become task boxes. UI properties (`collapsed`, `card-*` scheduling) are dropped. Remaining block properties are written as `key: value` so they do not turn into concept cards.
- **Notion.** The 32 character ids are removed from every path, relative links become wikilinks, images become embeds, the property lines under a database page title become frontmatter and every CSV export becomes a Markdown table note (`_all.csv` duplicates are skipped).
- **Markdown folders** are copied byte for byte, skipping `.obsidian`, `.trash` and `.gyrus`.

## Milestone 6: Deploy

- **The CLI bundle is the whole server.** esbuild bundles the CLI, server, MCP, Anki and importer code with all npm dependencies into one `gyrus.js` (about 3 MB) and copies the web build next to it. The runtime image is `node:24-slim` plus that folder, with no `node_modules` and no native modules.
- **Container defaults.** The image runs as the `node` user, keeps the vault in the `/vault` volume, runs `gyrus init` on start (a no-op on an existing vault) and binds 0.0.0.0 inside the container. Compose publishes it on 127.0.0.1:4747 only, and passes `ANTHROPIC_API_KEY`, `GYRUS_TOKEN` and the required `GYRUS_PASSWORD` through. The image has a health check and the server closes the vault cleanly on SIGTERM.
- **The image was not built here.** Building would pull base images into Docker storage outside the repository on a disk that is 85% full. The bundle was verified to run from a folder without `node_modules`, which is exactly what the runtime stage does.
- **The demo runs on a copy.** `pnpm demo` copies `demo-vault/` to the git-ignored `.run/demo-vault`, moves the exam dates to 3 and 7 weeks from today and simulates 40 days of review history, so the running demo never dirties tracked files and always has an exam three weeks out.

## Milestone 7: Obsidian plugin

- **Same core, same log.** The plugin bundles the browser-safe `@gyrus/core` entry (parser, FSRS replay, queue selection) and reads and appends `.gyrus/reviews.jsonl` through the vault adapter. Reviews done in Obsidian, the web app, the CLI and agents end up in one history. Queue selection and lazy id assignment were moved out of the Node-only `Vault` into pure core functions (`dueQueue`, `assignIds`) so the plugin and the server cannot disagree about what is due.
- **No index in Obsidian.** The plugin parses only notes that contain card syntax on load and on change. That is fast enough for vaults with thousands of notes and avoids SQLite in the plugin.
- **Writes use Obsidian's API.** A card's `^g-` id is inserted with `vault.process`, which is atomic inside Obsidian, so the editor never sees a stale file.
- **Highlighting in both modes.** A CodeMirror view plugin marks card lines, delimiters and clozes in the editor; a post processor marks delimiters in reading view. Styling uses the signal color and Obsidian's own variables for everything else, so it fits any theme.
- **Tested against a mocked Obsidian API.** Obsidian cannot run in this environment, so the plugin class is tested with an in-memory vault and adapter.

## Note taking (after milestone 7)

- **RemNote features on plain Markdown.** Every feature maps to syntax Obsidian understands: block references are `[[Note#^id]]`, portals are `![[Note#^id]]` embeds, zoom and folding are view state only, daily notes live in `Daily/YYYY-MM-DD.md`, templates in `Templates/` use `{{date}}`, `{{time}}` and `{{title}}` like Obsidian's core plugin, aliases come from the `aliases` frontmatter key. Files under `Templates/` never produce cards, otherwise their placeholders would become clozes.
- **Embeds are read-only renders.** An embedded note or block shows rendered Markdown with a link to its source; clicking into it edits the embed line itself. Live editing inside a portal would need a second editor per embed and a merge story for concurrent edits of the same block.
- **Links act on mousedown.** Clicking a rendered link would otherwise move the cursor first, turn the widget back into source text and swallow the click. Shift opens the target in the side pane, Mod or Ctrl click opens links on the line being edited, and tags open their tag page.
- **Rename rewrites wikilinks and embeds.** Moving a note updates `[[old]]`, `[[old#anchor]]`, `[[old|alias]]` and `![[old]]` in every note that resolved to it, keeping anchors and aliases. Markdown-style `[text](path.md)` links are left alone because their paths are relative to the linking file. Deleting moves the note to `.trash/`, like Obsidian.
- **Block ids are added on demand.** Referencing a block with `((` writes a `^g-` id into its line only at that moment, with the same byte-preserving splice as card ids.
- **The slash menu only opens after a space or at line start**, so URLs and paths never trigger it. Card types insert their delimiter with exactly one space on each side.
- **Pins are per browser.** Pinned notes live in localStorage instead of the vault, because pinning is a personal view preference and should not show up as a diff in a shared vault.
- **No AI chat sidebar.** As asked, the AI assistant panel was left out; card suggestions per note stay available.

## Remote access

- **Login with HTTP Basic Auth, required off localhost.** When `GYRUS_PASSWORD` is set, every route except `/api/health` asks for user `gyrus` and that password, and `gyrus serve` refuses to bind anything but a loopback address without it, so a misconfigured deploy fails instead of exposing the vault. Health stays open for container health checks and returns nothing but `ok`. Browsers send it along with fetches, server-sent events and the service worker, so the app needs no login screen. If `GYRUS_TOKEN` is also set, `/mcp` takes the bearer token instead, so agents do not need the password. Use it behind HTTPS when the server is reachable from the internet.

## Redesign (2026-10-20)

- **One accent, used once per screen.** Signal marks where you are (active nav, today's column, progress), focus and hover. Card syntax, clozes, due counts and badges are ink or steel; the first version used signal for all of them and read as noise.
- **The study skyline is the signature.** Like the contribution skyline on lucakammerer.de, the dashboard opens with one column per day: past reviews in neutral grey, today in signal, the coming reviews as outlines, and every exam as a labelled marker. It starts where your history starts, so a new vault is not two thirds empty.
- **Sentences instead of stat tiles.** The dashboard says what to do ("9 cards are due and 28 new ones are ready...") in large type under a display-size weekday, then lists courses like the homepage lists projects: date column, title, one line of facts, a thin readiness bar.
- **Notes get one column.** Backlinks, unlinked mentions, cards and suggestions moved below the note into label-column sections; the outline appears in the margin only on very wide screens. Note titles use the display style of the homepage name.
- **Text over icons.** Navigation, note actions and settings are words, not icon rows. The sidebar has no icons; folders are labels.
- **Badges appear on hover.** Each card line shows its schedule only when hovered, except cards due today, so a note reads like a note.
