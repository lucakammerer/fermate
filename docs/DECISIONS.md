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
- **Exam mode.** New cards are paced so all are introduced two days before the exam, and any interval that would end after the day before the exam is clamped to that day. Within 36 hours of the exam no clamping happens, otherwise the last review would loop.
- **Conflict-safe writes.** Writes go to a temp file in the same directory, are fsynced and renamed into place. A per-file mutex serializes writers in one process, and full-file writes carry the hash they were based on and fail with 409 on mismatch. Block updates re-read the file and splice by block id, so concurrent edits to different blocks never conflict.
- **Wikilinks resolve like Obsidian.** Exact path first, then the basename match closest to the linking note's folder, then the shortest path.
