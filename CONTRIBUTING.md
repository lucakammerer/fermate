# Contributing

Bug reports and pull requests are welcome. For something larger, open an issue first, so that nobody works for nothing.

1. `pnpm install`, then `pnpm demo` and `pnpm dev`.
2. Read [AGENTS.md](AGENTS.md). It has the rules of the code, for people too. For the interface read [docs/design.md](docs/design.md).
3. Before a commit: `pnpm typecheck && pnpm lint && pnpm test && pnpm build`. If you touch `crates`, also `cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings && cargo test --locked`.
4. Small commits with conventional messages, such as `fix: undo after a rename`.

A bug report helps most with a short note that shows the problem. Please leave out private notes.

Your contribution is under the MIT license of this repository.
