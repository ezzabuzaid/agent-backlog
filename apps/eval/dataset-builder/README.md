# eval-dataset-builder

Builds agent-backlog's evaluation datasets from the Claude Code sessions and the backlog, in the three layers of [docs/dataset-framework.md](../../../docs/dataset-framework.md): bronze (the sources as they are), silver (facts of the domain) and gold (one dataset's shape, not built yet, #9393). The datasets are `agent-backlog-search` (its searches, with no answers) and `agent-backlog-duplicates` (its pairs, with answers).

The search eval (`apps/eval/search`) shares no code with this project. It reads the published dataset at the commit that `apps/eval/search/src/collections/agent-backlog.ts` pins, `fa8776b`, which older scripts of this project made. Those scripts were deleted on 2026-12-22 and are in git history before that day. That commit stays on Hugging Face, and nothing here builds it again.

## Layout

- `src/pipeline.ts`: the default export is the one elt `Pipeline`: both connections, then every silver dataset, each after what it reads.
- `src/silver.ts`: the script of the `silver` target. It opens the file for elt, runs the pipeline and prints the counts.
- `src/destination.ts`: the `SQLiteDestination` of `output/warehouse.sqlite`, the one git-ignored SQLite file of every layer, kept apart by table prefix (`raw_*` for bronze, `silver_*`, `gold_*`). The path is relative to the project folder, where the Nx targets run.
- `src/bronze/`: the bronze layer, one file for each `Connection`: `coding-agent-sessions.ts` copies the Claude Code sessions, and `agent-backlog.ts` copies the backlog with elt’s `SQLiteSource` (each item’s newest version, removed items dropped until elt #9443; `item_events` in full; `backlog_item_tombstones`). The store’s path comes from backlog-store’s `getBacklogDatabasePath`. A connection's name and the id and target of each copy key its checkpoints, so a change of one copies the source again.
- `src/silver/`: one file for each silver dataset, which default-exports it and imports the tables it reads: `silver_backlog_calls`, `silver_backlog_items`, `silver_created_items`, `silver_lookups`, `silver_search_calls`, `silver_searches`, `silver_query_groups`, `silver_duplicate_notes`, `silver_duplicate_pairs`, `silver_duplicate_groups` and `silver_lookup_facts`.
- `src/backlog-cli/`: what `silver_backlog_calls` knows of the agent-backlog command: `command-lines.ts` reads its calls from a Bash command line, in the CLI's old and new grammar, and `shown-items.ts` says whether an output printed an item as a result.
- `src/gold/`: the gold datasets; empty until they are built (#9393).
- `src/layers.test.ts`: every file of `src/bronze/` default-exports a connection of the pipeline, and every file of `src/silver/` and `src/gold/` a dataset of the pipeline with the prefix of its layer; a helper lives outside these folders. ESLint refuses an import of a later layer (`eslint.config.mjs`).
- `src/testing/run-silver.ts`: runs the `silver` script in a home folder of a test, so a test reads what the real script wrote.

## Commands

`npx nx run eval-dataset-builder:silver` runs the pipeline and prints what each copy wrote, each table's rows and the lookup, reason and search counts. It copies the Claude Code sessions (the Mac's and devbox's, shared by Syncthing; `claudeCodeRoot`: `CLAUDE_CONFIG_DIR`, else `~/.claude`) with `@agent-backlog/coding-agent-sessions`, and the backlog (`~/.agent-backlog/backlog.sqlite`, read-only) with elt's `SQLiteSource`, into the bronze layer of [ADR 0001](docs/adr/0001-the-dataset-is-rebuilt-from-a-raw-event-log.md), and refreshes the silver layer in the same run.

A session whose transcript did not change is not read again, so a second run with no new transcripts writes no session row. A row outlives any transcript that leaves the store: the streams declare no deletions, and Claude Code keeps every session (`cleanupPeriodDays` 36500). `backlog_items` holds one row per item, its newest version, and a removed item's row leaves bronze (until elt #9443 keeps every version); `item_events` has no key, so each run copies it in full.

The file is git-ignored and can be reset: a run rebuilds the sessions from the transcripts (about 28 minutes) and the backlog from its current state, and a reset of one layer drops that layer's tables. The first run of silver on the real bronze (2026-12-21, #9404) took 2 m 29 s at a peak of 706 MB, since elt 0.24.41 keeps a computed dataset's inputs on disk (#9403). Nothing is imported from the published commits, and nothing here writes a dataset until `build` exists (#9393).
