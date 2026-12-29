# Using Fermate with agents

Fermate ships an MCP server, so any MCP client can search your notes, write cards and run review sessions with you. Everything an agent does ends up in your Markdown files and in `.fermate/reviews.jsonl`, exactly like edits from the web app or Obsidian.

## Get the `fermate` command

```sh
pnpm install
pnpm build
cd packages/cli && pnpm link --global   # puts `fermate` on your PATH
```

Without linking, use `node /path/to/fermate/packages/cli/dist/fermate.js` wherever this page says `fermate`.

There are two transports:

| Transport | Command or URL | Use when |
| --- | --- | --- |
| stdio | `fermate mcp --vault ~/Notes` | the client starts Fermate itself (Claude Code, Codex, Claude Desktop) |
| HTTP | `http://127.0.0.1:4747/mcp` | `fermate serve` is already running, for example in Docker |

Both can run at the same time on the same vault. Each process watches the files and the review log, so changes from one show up in the other.

`fermate mcp` needs `--vault` or `FERMATE_VAULT`, unless it starts in a folder that already has a `.fermate`.

Without a password the server answers only on localhost. Docker, `fermate serve -H <host>` and a proxy with a host name of its own need `FERMATE_PASSWORD`, and then `/mcp` asks for the login too. Set `FERMATE_TOKEN` in addition, and agents send `Authorization: Bearer <token>` instead of the password.

The public demo has no `/mcp`.

## Claude Code

```sh
claude mcp add fermate -- fermate mcp --vault ~/Notes
```

or, with the server running:

```sh
claude mcp add --transport http fermate http://127.0.0.1:4747/mcp
```

With `FERMATE_TOKEN` set, for example in Docker:

```sh
claude mcp add --transport http fermate http://127.0.0.1:4747/mcp --header "Authorization: Bearer <token>"
```

Use `--scope project` to store the server in the project's `.mcp.json` instead of your user settings.

## Codex

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.fermate]
command = "fermate"
args = ["mcp", "--vault", "/Users/you/Notes"]
```

## Claude Desktop

Add to `claude_desktop_config.json` (Settings, Developer, Edit Config) and restart the app:

```json
{
  "mcpServers": {
    "fermate": {
      "command": "fermate",
      "args": ["mcp", "--vault", "/Users/you/Notes"]
    }
  }
}
```

Claude Desktop does not inherit your shell's PATH. If `fermate` is not found, use the absolute path to `node` as `command` and `["/path/to/fermate/packages/cli/dist/fermate.js", "mcp", "--vault", "..."]` as `args`.

## Tools

| Tool | What it does |
| --- | --- |
| `search` | Full-text search over all notes (SQLite FTS5, prefix matching). Returns path, line, block id and a snippet. |
| `read` | Read a note by path or name, including its cards and their state, or a single block by id with all of its lines and the items below it. |
| `create` | Create a new note. Never overwrites. |
| `update_block` | Replace the text of one block, all of its lines, by its `^id`, keeping indentation, children and the id. |
| `create_cards` | Append cards to a note. Types: `basic`, `reverse`, `concept`, `descriptor`, `cloze`, `multiline`. Every card gets a `^g-xxxxxx` id right away. Text such as `std::move` in a question, an answer or the heading is written as code, so it makes no card of its own. If one of the cards has nothing to ask, none is written. |
| `get_due_cards` | Today's queue with answers. |
| `quiz` | The next due card without its answer, for asking you. |
| `grade_card` | Record `again`, `hard`, `good` or `easy` for a card key. With the `reps` of the card from `quiz`, a call that is sent again does not count twice. |
| `get_study_plan` | Exam dates, remaining new cards and a day by day plan. Cards without a course have an empty course in it. |
| `stats` | Due, new, retention, streak, exam readiness, forecast and recent activity. |

## Prompts that work well

- "Read my notes on caches and write ten cards into `Rechnerarchitektur/Caches.md`. Use cloze cards for definitions."
- "Quiz me on linear algebra. Ask one card at a time, wait for my answer, then grade it honestly."
- "Look at my study plan and tell me what to focus on this week."
- "Search for every card about eigenvalues and fix the ones whose answers are wrong with update_block."

## AI card generation without an agent

The web app and the CLI can suggest cards for a note on their own using the Anthropic API. Set `ANTHROPIC_API_KEY` before `fermate serve`, and each note offers suggestions, or run:

```sh
fermate cards generate "Caches"           # print suggestions
fermate cards generate "Caches" --apply   # append them to the note
```

Generation uses `claude-sonnet-5-5` with structured output. Nothing is sent anywhere unless you trigger it.
