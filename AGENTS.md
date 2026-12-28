# AGENTS.md

Guidance for coding agents working on this repository.

## What this is

Fermate is a local-first RemNote replacement: a Markdown vault is the source of truth, cards use RemNote syntax, scheduling is FSRS, and there is a web app, a CLI, an MCP server, Anki sync, importers and an Obsidian plugin. Read `docs/architecture.md` first and `docs/DECISIONS.md` before changing behavior.

## Commands

```sh
pnpm install
pnpm typecheck && pnpm lint && pnpm test && pnpm build   # all four must pass before a commit
cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings && cargo test --locked   # and these three
pnpm demo --reset                                        # fresh demo vault in .run/demo-vault
node packages/cli/dist/fermate.js serve --vault .run/demo-vault --port 4747
pnpm e2e .run/demo-vault                                 # browser checks against a running server
pnpm gates /tmp/gates --release                          # release gates of SPEC.md on 10,000 notes, both cores
pnpm screenshots                                         # docs/screenshots, light and dark, desktop and mobile
pnpm screenshots site                                    # pictures of the website; the server needs FERMATE_SITE=1 and FERMATE_URL ends with /app
```

## Layout

- `packages/core`: parser, cards, scheduling, stats. The main entry must stay free of Node APIs because the web app and the Obsidian plugin import it. Node code lives in `src/node`.
- `crates/core`: the Rust port of `packages/core`, see `SPEC.md` and `PLAN.md`. The TypeScript core stays the reference; `tests/reference.rs` runs both on the same input and needs `pnpm install`.
- `crates/server`: the Rust port of `apps/server`, not the default yet. `tests/reference.ts` asks both servers the same. Run it with `FERMATE_VAULT=.run/demo-vault FERMATE_WEB_DIR=apps/web/dist PORT=4747 cargo run -p fermate-server`.
- `crates/importers`: the Rust port of `packages/importers`, compared with it in the same way.
- `crates/cli`: the Rust port of `packages/cli`, so far `init`, `doctor`, `review` and `cards generate`. Its `tests/reference.rs` runs the same commands with both CLIs.
- `crates/mcp`: the Rust port of `packages/mcp`, compared with it in the same way. `answer` handles one message, `stdio.rs` is the only transport so far.
- `apps/web/site`: the website, built into `apps/web/dist/site`. With `FERMATE_SITE=1` both servers show it on `/` and the app on `/app/`. Its files are the only ones that need no password. Addresses in the code of the app start with `base` from `lib/base.ts`, links of wouter do not.
- `apps/server`, `apps/web`, `packages/mcp`, `packages/anki`, `packages/importers`, `packages/cli`, `plugins/obsidian`: see the architecture doc.
- `demo-vault/`: fixture and demo content. Tests copy it; never point a running server at it directly, use `pnpm demo`.

## Rules

- Never rewrite a whole note. Edit through `Vault.edit`, `Vault.updateBlock` or the splice helpers in `core/src/edit.ts` so untouched bytes stay identical. The round-trip test enforces this.
- Opening or indexing a vault must not change any note. Card ids are written only on review, sync or agent creation.
- `reviews.jsonl` is append-only. Corrections are new entries (undo tombstones), never edits.
- Importers return an `ImportPlan`; applying it never overwrites.
- Keep code lean: no speculative options, no comments that narrate code, reuse existing helpers and packages (lucide-react for icons).
- Tests must catch a realistic bug that no other test catches. Do not test declarative code or one-liners.
- Design: `docs/DESIGN.md` is binding. A tinted frame with sidebar and tabs around one light work area, Inter with Newsreader for headings, and all colours, sizes and parts from `apps/web/src/design.css`, which is shared with another app. One dark main button per view, everything else quiet, an empty view names the next step, and nothing on the page that nobody asked for.
- The name of the app stands only in `brand.json` (`APP_NAME`, `app_name()`).
- Copy: English and German strings live in `apps/web/src/lib/i18n.tsx`; add both. No em dashes anywhere.
- Commits: small conventional commits. No co-author or generated-by lines.
