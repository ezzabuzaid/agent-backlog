# Agent Backlog

A repository-local SQLite backlog that coding agents maintain through a global
CLI. Each repository owns its backlog database while the CLI derives repository
identity from Git.

## Storage

One global database for every repository: `~/.agent-backlog/backlog.sqlite`
(plus its WAL files while open), and its search index beside it:
`~/.agent-backlog/search.sqlite`. No per-repo files. Two settings:
`AGENT_BACKLOG_URL`, which, when set, sends every command to the server that
`agent-backlog serve` runs (that server then owns the database and reads its
own embedding server setting); and `AGENT_BACKLOG_EMBEDDING_URL`, the
OpenAI-compatible base URL (such as `http://127.0.0.1:8080/v1`) of the llama.cpp
server of `--similar`, which serves `Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0` with
`--embeddings --pooling last`. Unset, `--similar` fails and `--search` still
works.

The first command run inside a repository registers it by its canonical Git
common directory, and the repository name derives from that directory too, so
commands run from worktrees identify (and name) the same logical repository as
the main checkout.

## One backlog for two machines

`agent-backlog serve [--port <n>]` serves the database of its machine and its
search index on `127.0.0.1` (default port 47801; `0` for any free port). It
prints one line with its URL, `agent-backlog serves http://127.0.0.1:47801`,
and stops on SIGTERM or SIGINT: it answers the operations in flight, closes the
server and the database, and ends by that signal.

With `AGENT_BACKLOG_URL` set to such a server's origin, every command runs on
that server: reads, writes, `list --search` and `list --similar` (the server
embeds through its own `AGENT_BACKLOG_EMBEDDING_URL`). The Git checks of
`clean` conditions and the npm checks of `published` conditions still run on
the machine of the command. Unset, the command opens the local database, as
before. A request that gets no answer is sent again, up to 4 sends within
10 s: a read always, a write only when its connection never opened, so a write
is never applied twice. A set URL never falls back to the local database: when
the server still does not answer, the command fails with
`agent-backlog server at <url> does not answer`, reason `network_error` and
exit code 1. The explorer reads the same variable.

## Install the global command

From the root of this repo, after `npm install`:

```sh
cd apps/cli
npm link
```

The code lived in text2sql's `tools/playground/agent-backlog` until 2026-12-01;
its history is there, up to text2sql commit `eaad5da60`. From 2026-12-01 to
2026-12-04 it lived in agent-plugin's `tools/agent-backlog`; that history is in
agent-plugin, up to commit `a1d5f402`.

Then use it from any directory:

```sh
agent-backlog add "Prevent generated client edits" \
  --kind risk \
  --work-type internal \
  --description "Agents repeatedly edit generated API files." \
  --source codex

agent-backlog doctor
agent-backlog list --status open
agent-backlog list --all-repos
agent-backlog list --repo text2sql --kind defect
agent-backlog list --work-type unplanned
agent-backlog list --all-repos --search "generated edits"
agent-backlog list --all-repos --similar "agents edit generated files" --limit 5
agent-backlog repos
agent-backlog repos move alpha ../alpha-moved
agent-backlog stats
agent-backlog explore
agent-backlog list --kind defect --json
agent-backlog done 1
```

A failed command writes its message and next command to stderr. With `--json`
it writes nothing to stdout and one single-line JSON document to stderr:
`{status, reason, message, data, next, userActionRequired?}`, where `status` is
`action_required` when an input or a human's approval would let it run. Exit
codes: 2 for a usage error or a missing input, 1 for any other failure, 130 for
a cancel. With `--json`, `--non-interactive`, `CI`, an agent (`CLAUDECODE`,
`CLAUDE_CODE_ENTRYPOINT`, `AI_AGENT`) or no terminal, nothing prompts: a
missing input fails with `missing_value`, and `remove` without `--yes` with
`confirmation_required`. `agent-backlog <command> --help` shows each command's
own options; an option of another command fails with `unknown_option`.
A command's options come after its name: only `--json` and
`--non-interactive` may come before it, so `agent-backlog --repo x list` fails
with `unknown_option` where `agent-backlog list --repo x` runs.

Every item is classified on two axes:

- `--kind` — what the item **is** (Unicorn Project investment categories):
  `feature` (new capability) · `defect` (incorrect behavior) · `risk`
  (security/reliability/recurring-failure exposure) · `debt` (friction that
  slows future work).
- `--work-type` — how the work **entered the system** (Phoenix Project four
  types): `business` (direct customer/business value) · `internal` (own
  capability/tooling) · `change` (scheduled modification) · `unplanned`
  (interrupt or incident).

`stats` reports the open distribution on both axes plus the completed-last-30-days
unplanned share — the ratio the work-type axis exists to measure.

`add` and `list` default to the current Git repository. `--repo <name|id>`
selects another registered repository instead, and `update <id> --repo <name|id>`
moves an item to another registered repository. When a checkout moves or is
cloned again, its first command registers a new, empty repository;
`repos move <name|id> <new folder>` points the old repository at the new
folder instead, keeping its id, items and conditions, and deletes the empty one.
It refuses when the new folder's repository already holds items. `repos`,
`explore`, `list --all-repos`, and `add` or `list` with `--repo` work from any
directory.

`list --ids <id,...>` lists the existing items of those ids from every repository
and status, unless `--repo`, `--status`, `--kind` or `--work-type` narrow it; ids
that do not exist are left out. It refuses `--search`, `--similar` and `--session`,
and it works from any directory.
Run `agent-backlog --help` for the list of commands, and
`agent-backlog <command> --help` for the options of one command. Fully specified
commands never prompt; missing interactive values and the cross-repository
explorer use Clack prompts.

`doctor` checks the configured storage path, Node and SQLite versions, schema
version, database integrity, foreign key consistency, and current Git repository
registration. It is read-only and exits unsuccessfully when a required check
fails. Outside a Git repository, the registration check is reported as skipped.

## Readiness

This section describes the design of #4203.
`CONTEXT.md` defines the terms, and
`docs/adr/0001-an-item-is-ready-when-its-conditions-are-met.md` records the
decision.

Some items cannot start until a fact is true. Give that fact to the tool as a
condition. An open item is ready when all its conditions are met.

Add conditions when you add an item, or later with `wait`:

```sh
agent-backlog add "Move bench.ts to images.prune" --kind debt --work-type internal \
  --published '@zukhruf/docker@>=0.8.11'
agent-backlog wait 4190 --clean 'deepagents:apps/docs/**'
agent-backlog wait 4135 --after 4195
agent-backlog wait 4135 --until "a third consumer reads the same data"
```

Ask the user a question, and record the answer in the user's own words:

```sh
agent-backlog ask 3692 "Make ContextEngine take a clock now?"
agent-backlog decide 3692 "Backlog, not now"
```

Find work that can start, and the questions that wait for the user:

```sh
agent-backlog ready --all-repos
agent-backlog decisions --all-repos
```

When an until event happens, mark the condition met with a note:

```sh
agent-backlog met <condition-id> --note "packages/x is the third copy"
```

The tool checks blocked-by conditions in the database, published conditions
with `npm view`, and clean conditions with `git status`. If a check cannot
answer, the condition is unknown, and the item is not ready.

`ready` tells you that the work can start. It does not tell you that the work
is still necessary. Check the premise of the item before you start.

## Sessions

Each write of an item records one event when the CLI runs with
`CLAUDE_CODE_SESSION_ID` set, as Claude Code sets it for every Bash call of a
session and its subagents: `add`, `update`, `wait`, `met`, `ask`, `decide`,
`done`, `reopen` and `remove`, with the command name as the action. Without the
variable, a write records no event. The event and its write commit in one
transaction.

List the items that a session wrote, in any status:

```sh
agent-backlog list --session "$CLAUDE_CODE_SESSION_ID" --all-repos --json
```

Each item of the JSON carries `sessionEvents`, the writes of that session to
it, oldest first: `[{ "action": "add", "atMs": 1795000000000 }, …]`. Without
`--all-repos` or `--repo`, the list keeps to the current repository, as `list`
does. `--session` takes no `--search` or `--similar`. A removed item is not
listed, but its events stay in `item_events`.

## The explorer

The web UI over the same database is its own app: [`apps/explorer`](../explorer/README.md).

## SQLite contract

The schema uses `STRICT` tables, database-generated millisecond timestamps, a
stored status generated from `completed_at_ms`, repository summary and joined
backlog views, focused update and version triggers, and the `item_events`
table of the session writes. Search reads
`~/.agent-backlog/search.sqlite`, which an elt pipeline keeps from the changes of
the backlog before each search: one passage per item, its keywords (FTS5) and
its vector (Qwen3-Embedding-0.6B on a llama.cpp server run with
`--embeddings --pooling last`, 1024 dimensions) of the item's first 3,500
characters; a query is embedded whole. Each vector is named by its
model, `llama.cpp.embedding/Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0 (1024
dimensions)`, so a change of server name or model embeds every item again.
Delete the file
and the next search makes it again. The implementation
uses the SQLite engine bundled with the active Node runtime through `node:sqlite`.

A file at schema 4, 5 or 6 upgrades step by step to the current schema when it
opens; any other version fails with an explicit error. The v2 → v3 one-off migration (single-axis
`bug`/`improvement`/`guardrail` to the two-axis model, with
`work_type = 'internal'` backfill) and the per-repo → global consolidation were
both executed on 2026-07-17; the migration code was removed afterwards. The
v3 → v4 one-off migration, which added the readiness tables, ran on 2026-11-10,
and its code was removed afterwards.
