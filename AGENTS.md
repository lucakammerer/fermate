# AGENTS.md

For coding agents, and for everyone else who changes this repository. Read [docs/architecture.md](docs/architecture.md) first and [docs/decisions.md](docs/decisions.md) before you change behaviour.

## Commands

```sh
pnpm install
pnpm typecheck && pnpm lint && pnpm test && pnpm build                                           # before every commit
cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings && cargo test --locked   # if you touch crates
pnpm demo --reset --from demo-vault                                                              # test notes in .run/demo-vault
node packages/cli/dist/fermate.js serve --vault .run/demo-vault
pnpm e2e .run/demo-vault                                                                         # browser checks against that server
pnpm gates <new folder> --release                                                                # speed with 10,000 notes, both cores
pnpm secrets                                                                                     # looks for keys and private paths
```

`pnpm e2e` needs Chromium; `CHROME_PATH` names it.

## Layout

- `packages/core`: parser, cards, scheduling, statistics. Its main entry has no Node APIs, because the web app, the website and the Obsidian plugin use it. Node code is in `src/node`.
- `apps/web`: the app. `apps/web/site`: the website, which is only shown with `FERMATE_DEMO=1`.
- `apps/server`, `packages/*`, `plugins/obsidian`: see the architecture.
- `crates/*`: the port to Rust, one crate for each package. The TypeScript code is the reference; the tests `reference.rs` run both on the same input and need `pnpm install`.
- `demo`: the sample notes of the public demo, the same in German and English. `demo-vault`: the notes of the tests, with odd line endings on purpose. Never serve either of them directly, `pnpm demo` makes a copy.

## Rules

- Never rewrite a whole note. Edit through `Vault.edit`, `Vault.updateBlock` or the helpers in `core/src/edit.ts`, so that untouched bytes stay the same.
- Opening or indexing a vault changes no note. Ids of cards are written on a review, a sync or by an agent.
- `reviews.jsonl` only grows. A correction is a new line.
- Importers return a plan, and applying it never overwrites.
- Lean code: no speculative options, no comments that repeat the code, existing helpers first.
- A test must catch a realistic bug that no other test catches.
- Interface: [docs/design.md](docs/design.md) is binding. Strings are in `apps/web/src/lib/i18n.tsx`, German and English. No em dashes, no exclamation marks.
- The name of the app stands only in `brand.json`.
- Small conventional commits.
