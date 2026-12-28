# Using Gyrus with agents

Gyrus ships an MCP server, so any MCP client can search your notes, write cards and run review sessions with you. Everything an agent does ends up in your Markdown files and in `.gyrus/reviews.jsonl`, exactly like edits from the web app or Obsidian.

## Get the `gyrus` command

```sh
pnpm install
pnpm build
cd packages/cli && pnpm link --global   # puts `gyrus` on your PATH
```

Without linking, use `node /path/to/gyrus/packages/cli/dist/gyrus.js` wherever this page says `gyrus`.

There are two transports:

| Transport | Command or URL | Use when |
| --- | --- | --- |
| stdio | `gyrus mcp --vault ~/Notes` | the client starts Gyrus itself (Claude Code, Codex, Claude Desktop) |
| HTTP | `http://127.0.0.1:4747/mcp` | `gyrus serve` is already running, for example in Docker |

Both can run at the same time on the same vault. Each process watches the files and the review log, so changes from one show up in the other.

`gyrus mcp` needs `--vault` or `GYRUS_VAULT`, unless it starts in a folder that already has a `.gyrus`.

Without a password the server answers only on localhost. Docker, `gyrus serve -H <host>` and a proxy with a host name of its own need `GYRUS_PASSWORD`, and then `/mcp` asks for the login too. Set `GYRUS_TOKEN` in addition, and agents send `Authorization: Bearer <token>` instead of the password.

## Claude Code

```sh
claude mcp add gyrus -- gyrus mcp --vault ~/Notes
```

or, with the server running:

```sh
claude mcp add --transport http gyrus http://127.0.0.1:4747/mcp
```

With `GYRUS_TOKEN` set, for example in Docker:

```sh
claude mcp add --transport http gyrus http://127.0.0.1:4747/mcp --header "Authorization: Bearer <token>"
```

Use `--scope project` to store the server in the project's `.mcp.json` instead of your user settings.

## Codex

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.gyrus]
command = "gyrus"
args = ["mcp", "--vault", "/Users/you/Notes"]
```

## Claude Desktop

Add to `claude_desktop_config.json` (Settings, Developer, Edit Config) and restart the app:

```json
{
  "mcpServers": {
    "gyrus": {
      "command": "gyrus",
      "args": ["mcp", "--vault", "/Users/you/Notes"]
    }
  }
}
```

Claude Desktop does not inherit your shell's PATH. If `gyrus` is not found, use the absolute path to `node` as `command` and `["/path/to/gyrus/packages/cli/dist/gyrus.js", "mcp", "--vault", "..."]` as `args`.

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
| `grade_card` | Record `again`, `hard`, `good` or `easy` for a card key. |
| `get_study_plan` | Exam dates, remaining new cards and a day by day plan. Cards without a course have an empty course in it. |
| `stats` | Due, new, retention, streak, exam readiness, forecast and recent activity. |

## Prompts that work well

- "Read my notes on caches and write ten cards into `Rechnerarchitektur/03 Caches.md`. Use cloze cards for definitions."
- "Quiz me on Linear Algebra. Ask one card at a time, wait for my answer, then grade it honestly."
- "Look at my study plan and tell me what to focus on this week."
- "Search for every card about eigenvalues and fix the ones whose answers are wrong with update_block."

## AI card generation without an agent

The web app and the CLI can suggest cards for a note on their own using the Anthropic API. Set `ANTHROPIC_API_KEY` before `gyrus serve` and a "Generate cards" panel appears next to each note, or run:

```sh
gyrus cards generate "03 Caches"           # print suggestions
gyrus cards generate "03 Caches" --apply   # append them to the note
```

Generation uses `claude-sonnet-5-5` with structured output. Nothing is sent anywhere unless you trigger it.
