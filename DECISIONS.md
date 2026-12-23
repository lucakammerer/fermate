# Decisions of the Rust port

- **Crates live in `crates/`, modules keep their TypeScript names.** `packages/*` is a pnpm glob, and `crates/core/src/markdown.rs` next to `packages/core/src/markdown.ts` makes the reference easy to find.
- **Exact toolchain pin.** `rust-toolchain.toml` names a patch release, so formatting and lints cannot change under a commit. Updating it is its own commit.
- **The workspace starts with `indent_width`.** An empty crate would make the Rust gate pass without checking anything. The function is needed by the block parser and its expected values come from the TypeScript core.
- **`cargo test` drives the reference.** `crates/core/tests/reference.rs` streams calls with the Rust answers to `reference.ts`, which runs the exported TypeScript function of that name through tsx. A ported function needs one more test there and no bridge code. The Rust CI job therefore installs the pnpm packages.
- **Answers are compared in JavaScript.** There `2` and `2.0` are the same number and floats parse exactly. `serde_json` treats the first pair as different and by default may round the last digit when parsing, which would report differences in FSRS values that do not exist.
