# 1. The dataset is rebuilt from a raw event log

Status: accepted, 2026-12-17. Tracked in #8990. Survey: `~/.claude/scratch/research/eval-dataset-pipeline-practice.md`.

Amended on 2026-12-17: the layers are built on Ezz's elt, not on a log of this project's own. Ezz wants the medallion shape as the framework for every eval dataset, so each layer goes to the package that owns its concept. Bronze is an elt copy into SQLite (`@eltjs/elt-sqlite`) by a new Claude Code source (#9067), our own code in this repo's `packages/` that uses elt as its machinery and never moves into the elt repo (Ezz, 2026-12-17). Its tool-call stream declares `expiresBy`, so rows outlive transcripts that Claude Code deletes (elt README, "Expiring upstreams"). Silver is the rules of this project over that table. Gold stays `@zukhruf/evals`. The decisions below on split membership, frozen sets, dated sets, releases and the backup of the raw store stand; `backlog-calls.sqlite` and its key are replaced by the elt destination and the source's keys.

Amended again on 2026-12-17: the dataset starts from day 0 (Ezz: "do not care about the existing dataset … think as we are starting from day 0"). The published commits stay on Hugging Face as history, but nothing is imported from them: every query gets its split from the hash rule, the frozen set `2026-12-15` and its import are dropped, and the proof of the switch is that `build` over the same raw store writes the same bytes twice, not that it rebuilds fa8776b. The source is `@agent-backlog/coding-agent-sessions` in `packages/coding-agent-sessions`, one source per trajectory store, so Codex fits later.

Amended on 2026-12-18: the standing design is [docs/dataset-framework.md](../../../../../docs/dataset-framework.md), and these parts of the decisions below are replaced there. Bronze is `output/raw/bronze.sqlite` with every session's `sessions`, `steps` and `tool_calls` streams, not only the agent-backlog Bash calls (c1c39ae); its streams declare neither `emitsDeletes` nor `expiresBy`, so a row outlives any transcript that leaves the store (fa05a6b). In silver, a step that reads one row and needs code is a rule and a step that relates rows is SQL: the pairing of a search with the next pick is a `View` (2c550b0). A query's role (dev or test) is hashed from its group (the same session, the same normalized text, or near-duplicates), not from its id, and its release is the first cut-off on or after it was first seen; a Hugging Face split is a named selection over role and release with a minimum size, not a dated set (b7b6c71, c9e171a). Determinism means the same bronze as-of point and the same rule versions give the same bytes. The commands are `extract`, `build`, `publish`, `backup` (bronze only) and `synthesize` (97a2e10, 36a54de). The framework's code is built in this repo's `packages/` and moves to littlebit once littlebit publishes (Ezz, 2026-12-18).
Amended on 2026-12-20: bronze has no backup. The reason for one below ("the raw log cannot be rebuilt once transcripts are deleted") no longer holds: Claude Code keeps every transcript (cleanupPeriodDays 36500, 2026-12-18), the dataset is rebuilt from the transcripts and the backlog store (2026-12-19), and bronze keeps no older item versions since the swap to elt’s SQLiteSource (#9440). Ezz dropped the Hugging Face upload; #9209 is closed.
Amended on 2026-12-21: a query's release is the first release whose build saw it, not the first cut-off on or after it was first seen; a query that reaches bronze late (a machine Syncthing had not shared) joins the next open release, so bronze needs no freshness or reconciliation checks (#9457 closed). See docs/dataset-framework.md, ruling of 2026-12-21.
Amended on 2026-12-21: bronze is no longer its own file. Every layer lives in one SQLite file, `output/warehouse.sqlite`, with bronze's tables named `raw_*` (Ezz's ruling of 2026-12-21 in docs/dataset-framework.md, #9557).
Amended on 2026-12-22: a query's group links through kept lookups only, by the same session or the same normalized text; near-duplicates are counted by a gold warn check, not linked (#9396, #9573, #9578). Silver tags each lookup `kept` or with a reason, and a published dataset's checks run in `build` (docs/dataset-framework.md, rulings of 2026-12-22).
Amended on 2026-12-22: the search dataset ships no qrels, so `build` writes its corpus and queries only, and Capricious judges them; the duplicates dataset keeps its qrels. A closed release is its published copy and is never rebuilt (#9616, #9583, packages/datasets ADR 0007).
Amended on 2026-12-22: a split has no minimum size, each subset holds its own splits, and one builder makes one dataset (packages/datasets ADR 0008). The new datasets hold no synthetic queries, so `synthesize` is not rebuilt.
Amended on 2026-12-22: silver lists every search an agent ran, not only the lookups, and a search's group is its session alone; the same words in several sessions are not linked, and the evaluation decides which searches count (#9616, #9653). The one-time builders named below, their sources, card code and publish targets are deleted, before gold and not after it; git history holds them.
Amended on 2026-12-22: there is no `extract` command. One pipeline, the default export of `src/pipeline.ts`, copies bronze and refreshes silver and gold in one run. The `draft` target runs it and then builds each dataset; it is not named `build`, since the pre-push hook runs that target of every project (88fbb9a, c9cb669, #9393). `build` names a release by its date, with no declared cut-off (Ezz, docs/dataset-framework.md).

Amended on 2026-12-26: the project has no `src/pipeline.ts` and no script of its own. `capricious-datasets build` of `@capricious/datasets` makes the pipeline from the files of `src/bronze`, `src/silver` and `src/gold` and builds each dataset, and the `draft` target runs it. A queries view says with `reason` alone whether a query is published (#11228).

Amended on 2026-12-23: silver has no lookups, lookup facts or created items any more, since no dataset reads them: the search dataset ships no qrels (12e179f, ruling of 2026-12-23 in docs/dataset-framework.md). Bronze keeps the rows they were made from.

Amended on 2026-12-23: one rule is left in code, the reader of agent-backlog searches in Bash lines (`silver_backlog_searches`), which also makes the id of a search. The duplicate notes and the answer texts are SQL views, since SQLite can do them, and the picks, the creates, the shown rule and the normalized text are deleted, since no dataset reads them (ruling of 2026-12-23 in docs/dataset-framework.md).

Amended on 2026-12-24: the framework moves to capricious as `@capricious/datasets` (#10134), not to littlebit. Until npm has the package, it stays in this repo's `packages/datasets` (#10139). The Claude Code source, `coding-agent-sessions`, keeps littlebit (#9370). See docs/dataset-framework.md, ruling of 2026-12-24.

Amended on 2026-12-25: that move is done. `@capricious/datasets` is on npm (capricious 5b4d412), this project installs it, and this repo's `packages/datasets` is deleted (#10139). The packages/datasets ADRs named above keep their numbers in [capricious `packages/datasets/docs/adr`](https://github.com/ezzabuzaid/capricious/tree/main/packages/datasets/docs/adr).

## Context

The search eval scores systems on the private dataset `ezzabuzaid/agent-backlog-search`, pinned at a commit. Scores are compared across weeks and graded by a paid judge, so a published query set must not change under them.

The builders treated the dataset as something to regenerate. Each one re-read the Claude Code transcripts through a "last N days" window and cut dev from test at a position in a sha256-sorted list. Every later change therefore became a one-time script on top of the published commit:

- `fresh-collections.ts` (930a600) diffed against an old commit, because nothing recorded when a query first appeared.
- `shown-lookups.ts` (2af7205) deleted rows in place, because removing rows moves a position-based dev/test boundary.
- `lookup-context.ts` (fa8776b) re-read the transcripts for `at` and `session`, which no layer had kept. On 2026-12-17 it can no longer rebuild fa8776b: 18 judged lookups are older than its 60-day window (#8992).
- `build-collections.ts` writes no `at` or `session`, so a new snapshot is refused until a patch runs on it (#8991).

Three causes sit under all four: no permanent raw record, a split that depends on the other queries, and rule changes applied by editing published files.

## Decision

The dataset is built in three layers, the medallion shape that Databricks, Kedro and Cookiecutter Data Science use. Only the last layer is published.

1. **Bronze: an append-only log of raw backlog calls.** `extract` reads the transcripts and appends each Bash call that runs `agent-backlog`: session, tool call id, step time, command line and the output text the agent saw (Claude Code's preview), in transcript order. A row is keyed by session and tool call id, written once and never edited. A fix to the reader is a new extractor version and a re-extract into new rows. The log lives at `apps/eval/dataset-builder/output/raw/backlog-calls.sqlite`, git-ignored like `output/cache/`: move it, never delete it. No leader stores raw events inside the published dataset, and neither does this one.
2. **Silver: rules as pure functions over bronze.** The CLI grammars, the pairing of a search with the next pick, the shown rule and the duplicate notes are the code in `src/sources/` today, run over bronze rows instead of live transcripts. A rule change is a code change and a rebuild, never a patch.
3. **Gold: the published collections.** `build` writes corpus, queries and qrels from silver. Each query row carries `at` and `session`, since bronze has them.

**A query's split is stored data, decided once.** A table `query_sets(query_id, subset, set, split, assigned_at)` in the same file holds each query's membership. A row is never changed. A new query gets its split from its own id: `sha256("agent-backlog-search:" + queryId)`, first byte below 128 is `dev`, else `test`, so adding or removing other queries never moves it (Google's ML guide, Lakshmanan, Géron; Phoenix and LangSmith store membership the same way).

**Existing sets are frozen, not remapped.** The membership of fa8776b (search and similar dev, test and fresh; duplicate test; the synthetic subsets) is imported once as set `2026-12-15`. Its queries and qrels are imported too, so the 18 lookups the transcripts no longer hold keep their rows. No source documents a remap of an existing split; TREC DL and MS MARCO keep old sets and add new ones.

**New queries arrive as dated sets.** Each release adds the queries first seen since the last release as a set named by its date, split dev/test by the hash rule. Its test half is held out until a decision uses it (LiveBench release dates, TREC DL one set per year).

**A release is a new pinned version.** Each publish is a new Hugging Face commit with a dated changelog line in this README and the extractor and rules versions in the card. A changed rule ships as a new named version of the sets it touches; the old commit stays pinned for old scores (MTEB `.v2` with `superseded_by`). Grades of unchanged (query, item) pairs are reused, so a rescore pays only for new pairs (LiveCodeBench `--continue_existing_with_eval`).

**Three commands, as Nx targets of `eval-dataset`:** `extract` (bronze; safe to run often), `build` (silver and gold into a fresh folder; the same inputs give the same bytes) and `synthesize` (the paid step, `estimate` or `write`, its queries and qrels under the `synthetic-` prefix with the generations cached, as today). `fresh-collections.ts`, `shown-lookups.ts` and `lookup-context.ts` are deleted; their history stays in git and in the dataset's commits.

**Proof of the switch:** `build` over the imported fa8776b sets writes fa8776b's queries, qrels and corpus files byte for byte.

## Alternatives that we did not choose

- **Keep a one-time script per change.** It is what failed: each script depends on a transcript window and an old commit, and #8992 shows one that can no longer run.
- **Re-split everything by the hash rule.** Cleaner, but it moves queries between dev and test, so every past verdict would need a paid regrade. No leader remaps a published split.
- **Store the raw log in the published dataset.** It would ship every agent's command lines with the eval; no surveyed leader does it.
- **Version on every edit (LangSmith, Langfuse, Phoenix).** Each rescore is paid here, so coarse named releases on Hugging Face commits fit better (MTEB, LiveBench, TREC).
- **Hash the query with its date (Google's variant).** It lets a repeated query sit in both dev and test, which is the leak a held-out eval must avoid.

## Consequences

- A rule change is a code change and a rebuild; no script edits a published file again.
- `extract` must run before the transcripts it needs are gone. It runs on a schedule on devbox, whose `~/.claude/projects` also holds Mac sessions (folders such as `-private-tmp-claude-501-…`, uid 501 being macOS); step 2 of #8990 checks that no Mac-only session is missing.
- The raw log cannot be rebuilt once transcripts are deleted, so its loss loses history. It is backed up to a private Hugging Face dataset repo of its own, pinned and versioned like the eval dataset (Ezz, 2026-12-17).
- #8991 and #8992 close when `build` writes `at` and `session` from bronze; #8993 closes when the README is rewritten for the three commands.
