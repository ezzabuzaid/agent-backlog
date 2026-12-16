# agent-backlog

A local backlog for coding agents, and its Claude Code mod.

| Folder                                               | What lives there                                                                                                                                                                                                                                                       |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`apps/cli`](./apps/cli/README.md)                   | The `agent-backlog` CLI: one SQLite backlog for every repository, with conditions, readiness, search, a terminal explorer and `serve`, which answers the CLI of another machine                                                                                        |
| [`apps/explorer`](./apps/explorer/README.md)         | The web UI over the same database, started by opening `explorer.playground`                                                                                                                                                                                            |
| [`apps/eval/search`](./apps/eval/search/README.md)   | The search eval, a capricious root: ranks the backlog by the real searches of agents (`items list --query` and `--similar`, `list --search` and `list --similar` before CLI ADR 0004) and duplicates, from a private Hugging Face dataset, and compares search systems |
| [`apps/eval/dataset`](./apps/eval/dataset/README.md) | The builders of that private Hugging Face dataset, from the backlog and the Claude Code transcripts                                                                                                                                                                    |
| `apps/sqlite-bench`                                  | The SQLite pilot's bench: captures the SQL of eight CLI commands with its results on a snapshot, and replays it under SQLite settings to measure them                                                                                                                  |
| [`backlog-tickets`](./backlog-tickets)               | A Claude Code mod: each `#7194` in a reply is a link, and a click shows the ticket from `agent-backlog items inspect <id> --json`; `/ticket-view` picks `band` (default), `pane`, `inline` or `full`                                                                   |

Install the mod from the `ezzabuzaid` marketplace:

```
/plugin marketplace add ezzabuzaid/agent-plugin
/plugin install backlog-tickets@ezzabuzaid
```

The commands are in [AGENTS.md](./AGENTS.md). The mod's tests: `claude plugin test backlog-tickets`.

The code moved here from agent-plugin on 2026-12-04; its earlier history is there, up to commit `a1d5f402`.
