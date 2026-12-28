# Agent Backlog

A repository-local SQLite backlog that coding agents maintain through a global
CLI. Each repository owns its backlog database while the CLI derives repository
identity from Git.

## Storage

One global database for every repository: `~/.agent-backlog/backlog.sqlite`
(plus its WAL files while open), and its search index beside it:
`~/.agent-backlog/search.sqlite`. No per-repo files. Two settings:
`AGENT_BACKLOG_URL`, which, when set, sends every command but
`doctor --on-copy` to the server that `agent-backlog serve` runs (that server
then owns the database and reads its own OpenRouter key); and `OPENROUTER_API_KEY`, the
[OpenRouter](https://openrouter.ai) key of `--similar`. Unset or empty,
`--similar` fails and `-q, --query` still works.

With the key, a search of either kind sends the title, description and source of
each new or changed item, of every repository, to
`perplexity/pplx-embed-v1-0.6b` at the host Perplexity, and `--similar` sends
its text too. Each request requires zero data retention.

`items create` registers the repository of the current checkout, by its
canonical Git common directory, and the repository name derives from that
directory too, so commands run from worktrees identify (and name) the same
logical repository as the main checkout. A read never registers a repository:
in a checkout that is not registered, `items list`, `conditions list` and
`ready` list nothing, and `items stats` counts zero.

## One backlog for two machines

`agent-backlog serve --port <PORT>` serves the database of its machine and its
search index on `127.0.0.1` (default port 47801; `0` for any free port). It
prints its URL on stdout, and `Ready on <URL>` once on stderr. It stops on
SIGTERM or SIGINT: it answers the operations in flight, closes the server and
the database, and ends by that signal.

With `AGENT_BACKLOG_URL` set to such a server's origin, every command but
`doctor --on-copy`, which reads the data files of its own machine, runs on that
server: reads, writes, `items list --query` and `items list --similar`
(the server embeds with its own `OPENROUTER_API_KEY`). The Git
checks of `clean` conditions and the npm checks of `published` conditions still
run on the machine of the command. Unset, the command opens the local database,
as before. A request that gets no answer is sent again, up to 4 sends within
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

## Commands

A command is a noun and a verb: `agent-backlog <noun> <verb> [<id>] [options]`
([ADR 0004](./docs/adr/0004-the-cli-follows-the-vercel-cli-grammar.md)). A noun
alone runs its `list`.

| Command                                           | What it does                                                    |
| ------------------------------------------------- | --------------------------------------------------------------- |
| `items list`                                      | Lists items, with their readiness                               |
| `items inspect <item>`                            | Shows an item with its conditions                               |
| `items create --title <TEXT>`                     | Creates an item, with conditions if given                       |
| `items update <item>`                             | Changes the fields of an item, or moves it with `--repository`  |
| `items complete <item>`, `items reopen <item>`    | Marks an item done, or open again                               |
| `items delete <item>`                             | Deletes an item and its conditions                              |
| `items stats`                                     | Shows how the open work is distributed                          |
| `conditions list`                                 | Lists conditions with their state                               |
| `conditions add <item>`                           | Adds conditions to an item                                      |
| `conditions remove <condition>`                   | Removes a condition from its item                               |
| `conditions resolve <condition> --message <TEXT>` | Marks an until condition met with a note, or answers a decision |
| `repos list`                                      | Lists the registered repositories                               |
| `repos relink <repository> --path <DIR>`          | Points a repository at the folder its checkout moved to         |
| `ready`                                           | Lists the open items that are ready, and marks them seen        |
| `doctor`                                          | Checks the installation                                         |
| `explore`                                         | Explores the backlog in a terminal                              |
| `serve`                                           | Serves the database of this machine over HTTP                   |
| `help [command]`                                  | Help for a command; with `--json`, every command as data        |

Examples, in a Git checkout:

```sh
agent-backlog items create --title "Prevent generated client edits" \
  --kind risk \
  --work-type internal \
  --description "Agents repeatedly edit generated API files." \
  --source codex

agent-backlog doctor
agent-backlog items list --status open
agent-backlog items list --all
agent-backlog items list --repository text2sql --kind defect
agent-backlog items list --work-type unplanned
agent-backlog items list --all --query "generated edits"
agent-backlog items list --all --similar "agents edit generated files" --limit 5
agent-backlog items list --item 4203,4210 --json
agent-backlog items inspect 4203
agent-backlog items complete 4203
agent-backlog items complete 4203 --duplicate-of 4100
agent-backlog repos list
agent-backlog repos relink alpha --path ../alpha-moved
agent-backlog items stats
agent-backlog explore
```

`agent-backlog --help` lists the commands, and `agent-backlog <command> --help`
gives the options of one command. `agent-backlog help --json` gives every
command as data: its operands, options, consent, context and result.

Options come after the command, only those of that command:
`agent-backlog items list --repository x` runs, and
`agent-backlog --repository x items list` fails with `unknown_option`, as an
option of another command does. `--json`, `--non-interactive` and `--no-color`
are global, and can come before the command too. A word of the grammar before
ADR 0004 (`list`, `show`, `done`, `repos move`) fails with `unknown_command`,
and its message names the new command.

Every item is classified on two axes:

- `--kind` — what the item **is** (Unicorn Project investment categories):
  `feature` (new capability) · `defect` (incorrect behavior) · `risk`
  (security/reliability/recurring-failure exposure) · `debt` (friction that
  slows future work).
- `--work-type` — how the work **entered the system** (Phoenix Project four
  types): `business` (direct customer/business value) · `internal` (own
  capability/tooling) · `change` (scheduled modification) · `unplanned`
  (interrupt or incident).

`items stats` reports the open distribution on both axes plus the
completed-last-30-days unplanned share — the ratio the work-type axis exists to
measure.

### An item that ended in another item

`items complete` takes one of two options that name the item where the work
lives now ([ADR 0006](./docs/adr/0006-an-item-is-completed-into-another-item.md)):

- `--duplicate-of <ITEM>`: the item was filed for the same problem or the same
  change as that item.
- `--merged-into <ITEM>`: the item was a different request, and that item took
  over its work.

```sh
agent-backlog items complete 1184 --duplicate-of 682
agent-backlog items complete 5585 --merged-into 5400
```

The box of the item then has the line `Duplicate of #682 <title> · done` or
`Merged into #5400 <title> · done`, with the title and the status of the other
item. Read the title: it shows a wrong ID. On an item that is done already, the
option writes the link or replaces the one it has, and the completion time
stays. When it replaces a link, the box also has the line
`Replaced: Duplicate of #700 <title>`, and with `--json` the item has the old
link as `replacedLink`, which is `null` when the option replaced none.
`items reopen` deletes the link.

When the item is completed without an option and its description says that it
ended in another item, such as "Closed as a duplicate of #682", stderr names the
two commands that record the link. With `--json` they stand first in `next`. The
tool never records a link from the description.

These calls fail and change nothing: both options together or the item itself
(`invalid_arguments`), an item that does not exist (`item_not_found`), and an
item that was itself completed into this one, directly or through others
(`completed_into_cycle`).

### Which repository

`items create`, `items list`, `items stats`, `conditions list` and `ready` act
on the repository of the current checkout. `-r, --repository <REPOSITORY>`
selects one registered repository instead, by name or ID (a repository whose
name is a whole number is selected by its ID), and `-a, --all` selects every
one. Outside a Git checkout, with neither option, they fail with
`missing_repository`. A command that takes an item or a condition ID finds it
in any repository, from any directory; so do `repos list`, `repos relink`,
`explore` and `doctor`. `items update <item> --repository <REPOSITORY>` moves an
item to another registered repository.

`items list --item <ITEM>` lists the existing items of those IDs (separated by
commas) from every repository and status, unless `--repository`, `--status`,
`--kind` or `--work-type` narrow it; IDs that do not exist are left out, and the
command exits 0. `items list` takes one selection: `--item`, `--session`,
`-q, --query` or `--similar`, with the filters `--kind`, `--work-type`,
`--status` and `--readiness`. `-n, --limit <NUMBER>` limits every list (with
`--similar`, the default is 10).

When a checkout moves or is cloned again, `items create` there registers a new
repository. `repos relink <repository> --path <DIR>` points the old repository
at the new folder instead, keeping its ID, items and conditions. When the
folder already has an empty registered repository, relink deletes it, and asks
first. It refuses with `repository_not_empty` when that repository holds items
or clean conditions name it.

### Modes, consent and exit codes

With `--json`, a command writes one JSON document to stdout. A result has the
noun as its key:

- A read of one: `{ "item": { …, "readiness", "conditions": [ … ] } }`. Each item
  of a result has `completedInto`: `{ "kind", "itemId", "itemTitle" }`, where
  the kind is `duplicate` or `merged`, or `null` when it was completed into
  none.
- A list: `{ "items" | "conditions" | "repositories": [ … ], "pagination": { "next": null } }`.
  In a checkout that is not registered, the list also has a `next` that names
  `items create`.
- A write: `{ "<noun>": { … }, "outcome", "next": [{ "command", "argv", "when"? }] }`.
  The outcome is the verb in the past tense (`created`, `updated`, `completed`,
  `reopened`, `deleted`, `added`, `removed`, `resolved`, `relinked`), or
  `unchanged` when the write changes nothing. `next` names `items inspect` after
  a write, and `items list` after a delete. `conditions add` gives
  `{ "item", "conditions": [the added ones], "outcome" }`; `repos relink` adds
  `deletedRepository` when it deleted an empty repository.
- A dry run: `{ "<noun>": { … }, "outcome": "planned", "effects": [ … ] }`.
- `items stats` gives `{ "stats": { … } }`, and `doctor` gives
  `{ "checks": [ … ], "ok" }`. `doctor --on-copy` gives
  `{ "outcome", "checks": [ … ] }`, where the outcome is `usable`, `unusable` or
  `no-verdict`.

A failed command writes its message and next command to stderr. With `--json`
it writes nothing to stdout and one single-line JSON document to stderr:
`{ "status", "reason", "message", "data", "next", "userActionRequired"? }`.
`status` is `action_required` when an input or a human's approval would let the
command run, and `error` otherwise. `reason` is one typed word, such as
`unknown_command`, `unknown_option`, `invalid_arguments`, `missing_value`,
`missing_repository`, `confirmation_required`, `item_not_found`,
`condition_not_found`, `item_has_dependents`, `completed_into_cycle`,
`condition_checked_by_tool`, `backlog_busy` or `network_error`.

Exit codes: 0 for success; 2 for a usage error or a missing input; 1 for any
other failure, and for `doctor` when a check fails; 130 for a cancel, also when
the user declines a confirmation; 75 when `doctor --on-copy` gives no verdict.

With `--json`, `--non-interactive`, `CI`, an agent (`CLAUDECODE`,
`CLAUDE_CODE_ENTRYPOINT`, `AI_AGENT`), or a stdin or stderr that is no
terminal, nothing prompts: a missing input fails with `missing_value`.

A write asks for consent by what it can lose:

- **Ordinary** (no question): `items create`, `items update`, `items complete`,
  `items reopen`, `conditions add` and `conditions resolve`.
- **Destructive** (a Yes/No question, or `-y, --yes`): `conditions remove` of a
  condition that holds a met note or an answer, and `repos relink` when it
  deletes an empty repository. Without a note or an answer, `conditions remove`
  asks nothing.
- **Severe** (type the item ID, or `-y, --yes`): `items delete`.

Without a prompt and without `--yes`, a destructive or severe write fails with
`confirmation_required`, which lists its effects in `data.effects`.
`--dry-run` on `items delete`, `conditions remove` and `repos relink` shows the
effects and changes nothing.

`doctor` checks the configured storage path, Node and SQLite versions, schema
version, database integrity, foreign key consistency, and current Git repository
registration. It is read-only and exits 1 when a required check fails. A
checkout that is not registered is a warning, and outside a Git repository the
registration check is reported as skipped.

`doctor --on-copy` tells whether this version of the tool can use the data
files of this machine, before you switch to it. It copies `search.sqlite` and
`backlog.sqlite` into a temporary folder in `TMPDIR`, also while a server writes
to them. On the copy it upgrades the schema when that is due, reads every stored
item, repository and condition, checks the integrity and the foreign keys,
creates one item, and finds that item with a keyword search and with a search by
meaning. It needs no key and sends nothing: a stand-in answers for the embedding
model, and the report gives the number of texts that a search by meaning would
send. That number never fails the check. It deletes the copy when it ends, also
after SIGINT or SIGTERM.

The first step that does not pass has the error, and the steps after it are not
run. The exit code is the outcome:

- 0, `usable`: this version can use the data.
- 1, `unusable`: this version cannot use the data.
- 75, `no-verdict`: a fault outside this version stopped the check, so it says
  nothing about the version. The data files cannot be copied, the disk is full,
  or the index on the copy was not ready in time. Run it again when the fault is gone.

It exits 2 when `AGENT_BACKLOG_URL` is set to a server, as the data files are
then on another machine, and 1 when that variable is not a URL. On the machine
that has the files, run:

```sh
env -u AGENT_BACKLOG_URL agent-backlog doctor --on-copy
```

## Readiness

This section describes the design of #4203.
`CONTEXT.md` defines the terms, and
`docs/adr/0001-an-item-is-ready-when-its-conditions-are-met.md` records the
decision.

Some items cannot start until a fact is true. Give that fact to the tool as a
condition. An open item is ready when all its conditions are met.

Add conditions when you create an item, or later with `conditions add`:

```sh
agent-backlog items create --title "Move bench.ts to images.prune" \
  --kind debt --work-type internal \
  --published '@zukhruf/docker@>=0.8.11'
agent-backlog conditions add 4190 --clean 'deepagents:apps/docs/**'
agent-backlog conditions add 4135 --blocked-by 4195
agent-backlog conditions add 4135 --event "a third consumer reads the same data"
```

Ask the user a question, and record the answer in the user's own words:

```sh
agent-backlog conditions add 3692 --question "Make ContextEngine take a clock now?"
agent-backlog conditions resolve <condition> --message "Backlog, not now"
```

Find work that can start, and the questions that wait for the user:

```sh
agent-backlog ready --all
agent-backlog conditions list --kind decision --state not-met --all
```

When an until event happens, mark the condition met with a note:

```sh
agent-backlog conditions resolve <condition> --message "packages/x is the third copy"
```

Remove a condition that was a mistake, by its ID. A condition with a met note
or an answer asks first:

```sh
agent-backlog conditions remove <condition>
```

The tool checks blocked-by conditions in the database, published conditions
with `npm view`, and clean conditions with `git status`. If a check cannot
answer, the condition is unknown, and the item is not ready. `conditions
resolve` on one of these three kinds fails with `condition_checked_by_tool`.
`items delete` of an item that other items wait on fails with
`item_has_dependents`, and its `next` names the `conditions remove` of each. It
fails with the same reason when other items were completed into the item:
`data.completedItems` has their IDs, and `next` inspects each.

`ready` tells you that the work can start. It does not tell you that the work
is still necessary. Check the premise of the item before you start.

## Sessions

Each write of an item records one event when the CLI runs with
`CLAUDE_CODE_SESSION_ID` set, as Claude Code sets it for every Bash call of a
session and its subagents. The action of the event is the name it had before
ADR 0004: `items create` records `add`, `items update` `update`,
`conditions add` `wait` (or `ask`, for a question), `conditions resolve` `met`
(or `decide`, for an answer), `items complete` `done` (or `update`, for a link
that it writes on a done item), `items reopen` `reopen`,
`items delete` `remove`, and `conditions remove` `remove-condition`.
`items update`, `items complete` and `items reopen` record no event when the
outcome is `unchanged`. Without the variable, a write records no event. The event and its write commit in one transaction.

List the items that a session wrote, in any status:

```sh
agent-backlog items list --session "$CLAUDE_CODE_SESSION_ID" --all --json
```

Each item of the JSON carries `sessionEvents`, the writes of that session to
it, oldest first: `[{ "action": "add", "atMs": 1795000000000 }, …]`. Without
`--all` or `--repository`, the list keeps to the current repository, as
`items list` does. `--session` takes no `--query` or `--similar`. A deleted item
is not listed, but its events stay in `item_events`.

## The explorer

The web UI over the same database is its own app: [`apps/explorer`](../explorer/README.md).

## SQLite contract

The schema uses `STRICT` tables, database-generated millisecond timestamps, a
stored status generated from `completed_at_ms`, repository summary and joined
backlog views, focused update and version triggers, the `item_events`
table of the session writes, the `filed_items` table, which a trigger
fills with the title, description and repository that each item was filed
with ([ADR 0005](docs/adr/0005-the-database-keeps-the-text-an-item-was-filed-with.md)), and the
`completed_into` table, which links a done item to the item it was completed
into ([ADR 0006](docs/adr/0006-an-item-is-completed-into-another-item.md)). Search reads
`~/.agent-backlog/search.sqlite`, which an elt pipeline keeps from the changes of
the backlog before each search: one passage per item, its keywords (FTS5) and
its vector (`perplexity/pplx-embed-v1-0.6b` on OpenRouter, 1024 dimensions) of
the item's first 3,500 characters; a query is embedded whole. Each vector is
named by its model and host,
`openrouter/perplexity/pplx-embed-v1-0.6b:perplexity (1024 dimensions)`, so a
change of either embeds every item again.
Delete the file
and the next search makes it again. The implementation
uses the SQLite engine bundled with the active Node runtime through `node:sqlite`.

A write waits up to five seconds for the write of another process, and then
fails with `backlog_busy`. A search that another process keeps from
`search.sqlite` for too long fails with `search_index_busy`.

A file at schema 4 to 10 upgrades step by step to the current schema when it
opens. During an upgrade, `doctor` answers at once, and every other command that
opens the local database waits for it, for up to one minute for each step, and
then fails with `backlog_busy`. A
command that goes to a server through `AGENT_BACKLOG_URL` does not wait: while
the server's own open waits, it gets no answer and fails. Any other version fails
at once with an explicit error. The v2 → v3 one-off migration (single-axis
`bug`/`improvement`/`guardrail` to the two-axis model, with
`work_type = 'internal'` backfill) and the per-repo → global consolidation were
both executed on 2026-07-17; the migration code was removed afterwards. The
v3 → v4 one-off migration, which added the readiness tables, ran on 2026-11-10,
and its code was removed afterwards.
