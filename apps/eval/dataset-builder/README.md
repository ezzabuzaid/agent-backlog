# eval-dataset-builder

Builds agent-backlog's evaluation datasets from the Claude Code sessions and the backlog, in the three layers of [docs/dataset-framework.md](../../../docs/dataset-framework.md): bronze (the sources as they are), silver (facts of the domain) and gold (one dataset's shape). The datasets are `agent-backlog-search` (its searches, with no answers) and `agent-backlog-duplicates` (its pairs, with answers).

The search eval (`apps/eval/search`) shares no code with this project. It reads the published dataset at the commit that `apps/eval/search/src/collections/agent-backlog.ts` pins, `fa8776b`, which older scripts of this project made. Those scripts were deleted on 2026-12-22 and are in git history before that day. That commit stays on Hugging Face, and nothing here builds it again.

## Layout

- `src/pipeline.ts`: the default export is the one elt `Pipeline`: both connections, then every silver table, then the gold tables and the two datasets, each after what it reads.
- `src/refresh.ts` and `src/draft.ts`: the two scripts that the `draft` target runs one after the other. `refresh.ts` opens the file for elt, runs the pipeline and prints the counts. `draft.ts` builds each dataset from the refreshed tables and prints what it wrote, or why a dataset was refused.
- `src/destination.ts`: the `SQLiteDestination` of `output/warehouse.sqlite`, the one git-ignored SQLite file of every layer, kept apart by table prefix (`raw_*` for bronze, `silver_*`, `gold_*`). The path is relative to the project folder, where the Nx targets run.
- `src/bronze/`: the bronze layer, one file for each `Connection`: `coding-agent-sessions.ts` copies the Claude Code sessions, and `agent-backlog.ts` copies the backlog with elt’s `SQLiteSource` (each item’s newest version, removed items dropped until elt #9443; `item_events` in full; `backlog_item_tombstones`). The store’s path comes from backlog-store’s `getBacklogDatabasePath`. A connection's name and the id and target of each copy key its checkpoints, so a change of one copies the source again.
- `src/silver/`: one file for each silver dataset, which default-exports it and imports the tables it reads: `silver_backlog_searches`, `silver_backlog_items`, `silver_searches`, `silver_query_groups`, `silver_duplicate_notes`, `silver_duplicate_pairs`, `silver_duplicate_groups` and `silver_sessions`.
- `src/backlog-cli/`: what `silver_backlog_searches` knows of the agent-backlog command: `command-lines.ts` reads its searches from a Bash command line, in the CLI's old and new grammar. It is the one rule in TypeScript; every other table of silver and gold is a SQL `View`.
- `src/gold/<dataset>/`: one folder for each published dataset, one file for each of its tables. `search/` has the corpus, the keyword searches and the `--similar` searches; it ships no answers. `duplicates/` has the corpus, the queries and the answers (`qrels.ts`), and `answer-texts.ts`, which cuts from an answer each line of its text and each clause of its title that names the ticket that asks for it: that note was written after the question and gives the answer away (Ezz, #9549). `search.ts` and `duplicates.ts` each default-export the `DatasetBuilder` of `@agent-backlog/datasets` that makes a dataset of them, and `card.md` is the text of its card.
- `releases/<dataset>/`: one record for each upload of a dataset, in git. Empty until the first upload (#8797).
- `eslint.config.mjs`: holds the layout. A file of `src/bronze/` default-exports its `Connection`, and a file of `src/silver/` or `src/gold/<dataset>/` its table with the prefix of its layer, or in gold a `DatasetBuilder`; a helper lives outside these folders. No file imports a later layer.
- `src/**/*.test.ts`: each test runs the real scripts in a home folder of its own and reads what a user sees. `src/gold/<dataset>/<dataset>.test.ts` files one backlog, or writes one set of sessions, and reads the published folder; `refresh.test.ts` and `draft.test.ts` read the printed lines and the exit code.

## Commands

`npx nx run eval-dataset-builder:draft` makes both datasets from the sources as they are now. It is not named `build`, since the pre-push hook runs the target `build` of every project.

First it runs the pipeline and prints what each copy wrote and the rows of each table. It copies the Claude Code sessions (the Mac's and devbox's, shared by Syncthing; `claudeCodeRoot`: `CLAUDE_CONFIG_DIR`, else `~/.claude`) with `@agent-backlog/coding-agent-sessions`, and the backlog (`~/.agent-backlog/backlog.sqlite`, read-only) with elt's `SQLiteSource`, into the bronze layer of [ADR 0001](docs/adr/0001-the-dataset-is-rebuilt-from-a-raw-event-log.md), and refreshes silver and gold in the same run.

Then it builds each dataset into `output/<dataset>/`: a Hugging Face folder with the card, the parquet files and `release.lock.json`. Each run replaces the draft of the last one. A dataset that a check refuses keeps its last good folder, the other one is still written, and the run exits 1. `node --conditions=@agent-backlog/source src/draft.ts` builds again from the same tables, and gives the same files.

A session whose transcript did not change is not read again, so a second run with no new transcripts writes no session row. A row outlives any transcript that leaves the store: the streams declare no deletions, and Claude Code keeps every session (`cleanupPeriodDays` 36500). `backlog_items` holds one row per item, its newest version, and a removed item's row leaves bronze (until elt #9443 keeps every version); `item_events` has no key, so each run copies it in full.

The warehouse is git-ignored and can be reset: a run rebuilds the sessions from the transcripts (about 28 minutes) and the backlog from its current state, and a reset of one layer drops that layer's tables. A run on 2026-12-22 took 51 seconds and copied the 12 sessions of 19,959 that had changed. Nothing is imported from the published commits.
