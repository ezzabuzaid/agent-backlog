# The dataset framework

This document is the standing guide for how this repo sources data for evaluation datasets. Every session that touches `apps/eval/dataset`, `packages/coding-agent-sessions`, or a new dataset follows it. A change to a rule here needs Ezz's ruling, recorded with its date.

The decision record is [ADR 0001 of eval/dataset](../apps/eval/dataset/docs/adr/0001-the-dataset-is-rebuilt-from-a-raw-event-log.md). The tracking item is #8990.

## Purpose

An evaluation dataset is a published artifact: systems are tuned and compared on it, and a paid judge grades their results. So a dataset must be rebuildable, comparable across versions, and never patched in place.

The first dataset (the search eval of agent-backlog, published as `ezzabuzaid/agent-backlog-search`) was built by five scripts. Four of them patched an earlier published commit, because the data had no permanent raw layer, the dev/test split depended on the other queries, and rule changes were applied by editing published files. One of those scripts could no longer run after its transcript window moved past its queries.

This framework replaces that with one shape that every future dataset uses: **ELT in a medallion layout, modelled as a graph of assets.** agent-backlog's search eval is its first use case, not its scope.

## Rulings

| Ruling                                                                                                                                                                                                                                                                                                                                                                                 | Date       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| The medallion layout (bronze, silver, gold) is the framework for every eval dataset. Design it with a library-creator mindset: each piece goes to the package that owns its concept.                                                                                                                                                                                                   | 2026-12-17 |
| elt is the machinery, never the home. The framework's own code lives in this repo's `packages/` and moves later to its own home, never into the elt repo.                                                                                                                                                                                                                              | 2026-12-17 |
| Start from day 0. Import nothing from the earlier published dataset; prove a build by determinism, not by a match to an old commit.                                                                                                                                                                                                                                                    | 2026-12-17 |
| Bronze never deletes a row. A source declares no deletions.                                                                                                                                                                                                                                                                                                                            | 2026-12-18 |
| Claude Code itself never deletes a session: `cleanupPeriodDays` stays 36500 on every machine, and no settings file may lower it (guardrail agent-plugin #9221).                                                                                                                                                                                                                        | 2026-12-18 |
| Gold is the Hugging Face dataset format (BEIR/MTEB retrieval columns, subsets and splits).                                                                                                                                                                                                                                                                                             | 2026-12-18 |
| Publishing is not code: the framework writes gold as a Hugging Face layout folder, and the `hf` CLI uploads it (an Nx target). No publication class wraps the CLI.                                                                                                                                                                                                                     | 2026-12-18 |
| Redaction of secrets belongs in elt, at ingestion (elt #9208). Until it exists, the bronze backup is uploaded unredacted to a private repo.                                                                                                                                                                                                                                            | 2026-12-18 |
| Every verified elt gap below is in elt's scope; elt is the medallion asset graph's machinery.                                                                                                                                                                                                                                                                                          | 2026-12-18 |
| The framework may be built now; no elt gap blocks building. Data checks (elt #9250) must exist before the first publish to a paid judge.                                                                                                                                                                                                                                               | 2026-12-18 |
| Each dataset is a project that uses the framework; the framework never names a dataset. agent-backlog's search eval is the project `apps/eval/dataset` (Nx `eval-dataset`), reshaped in place: its rules (CLI grammar, shown rule, duplicate notes) and the paid `synthesize` stay, its builders and HF mechanics go. It keeps its name.                                               | 2026-12-18 |
| Commands: `build` (code: the pipeline run, then gold written as the parquet folder), `publish` (the `hf` CLI: gold folder → the eval repo, a release), `backup` (the `hf` CLI: warehouse → the raw repo), `synthesize` (paid, outside `build`).                                                                                                                                        | 2026-12-18 |
| Design review (2026-12-18), accepted: roles hash the normalized query text; builds read bronze as of a fixed point; the corpus is the backlog as of the release cut-off; each split has a power-based minimum size; label quality is a gold check that gates a publish. Not taken: building this dataset without the framework layer, and a dbt-duckdb comparison before step D.       | 2026-12-18 |
| The layer lives in files and folders, not in elt: bronze is its own database (`bronze.sqlite`, irreplaceable, the only file `backup` uploads), silver and gold share `warehouse.sqlite` (rebuildable, never backed up); declarations sit in `src/bronze/`, `src/silver/`, `src/gold/` with layer-prefixed table names; a test in the project fails when a dataset reads a later layer. | 2026-12-18 |

## Concepts

**ELT.** Extract and Load the source as it is, then Transform inside the warehouse. Bronze is E + L; silver and gold are T.

**The three layers.**

| Layer  | Made by            | Holds                                                            | Answers                       |
| ------ | ------------------ | ---------------------------------------------------------------- | ----------------------------- |
| Bronze | a source (E + L)   | rows in the source's own shape, every field it gives             | what did the source say?      |
| Silver | domain rules (T)   | cleaned facts of the domain, one row per real thing, for any use | what happened?                |
| Gold   | consumer rules (T) | one consumer's exact shape                                       | what does this consumer need? |

The test between silver and gold: silver follows the domain and stays true if every consumer disappears; gold follows one consumer and exists only because that consumer exists. Two consumers mean two golds from one silver.

**Assets, not steps.** Each table is an asset that declares what it is made from. The dependencies form a directed acyclic graph (fan-in, fan-out), and the tool works out the order, what is stale and what to rebuild. Medallion is a tag on the nodes of that graph, not the graph itself. Study Dagster's software-defined assets and dbt's models, `ref()`, materializations, tests and exposures.

What an asset declares:

| Concept               | Meaning                                                                                                                                                                       |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Upstream dependencies | what it is made from; this builds the graph                                                                                                                                   |
| Transform             | a pure function or SQL from inputs to rows                                                                                                                                    |
| Materialization       | table (full rebuild), incremental (add what is new), view (computed on read), ephemeral (not stored)                                                                          |
| Partitions            | the slices it is built and rebuilt by, such as one session or one day; a partition mapping says which input slices make an output slice                                       |
| Rule version          | changes when the rule changes, so the asset and everything below it rebuild                                                                                                   |
| Data checks           | facts that must hold after a build (unique ids, references that exist, row counts in bounds, no query in two splits); a failed check fails the asset and stops its dependents |
| Contract              | its schema, the promise to its consumers                                                                                                                                      |

Properties every build keeps: idempotent (running twice changes nothing), deterministic (the same inputs and rule versions give the same bytes), lineage (which input rows made an output row), backfill (rebuild history partition by partition), snapshots of changing entities (a backlog item as it was when a search ran), and declared exposures (the consumers outside the graph, such as the search eval).

**Releases, roles and splits.** Each query carries two stored labels, decided once. Its **release** is the first release whose cut-off is on or after the time the query was first seen; a closed release never gains or loses a query (TREC DL's query set per year). Its **role** is `dev` (tune on it freely) or `test` (confirm a decision once), from `sha256(salt + ":" + normalizedQueryText)`: the first byte below the dev share of 256 is `dev`. The role hashes the query's **normalized text** (Unicode NFC, lower case, trimmed, inner whitespace collapsed), never its id: an id hashes the text and the answer, so one text with two answers would get two ids and could sit in both dev and test. A Hugging Face **split** is only a named selection over role and release, such as `dev` (role dev), `test` (role test, older releases) and `fresh-<release>` (role test, the newest release). A changed rule ships as a new named version of the splits it touches.

**Redaction.** Secrets are stripped at ingestion, before they land, because a credential has no analytic value (data minimization). Masking after landing is for sensitive values a consumer still needs; this framework has none today.

**Output, not source.** Everything in the published folder (the parquet files and the card's YAML) is written by `build` from the project's declarations and is git-ignored; if `build` can make a file again, nobody edits it. The one human part is the card's prose (what the dataset is, its source, license, limits), kept by the project in a `card.md` that `build` places under the generated YAML.

**Publishing.** Gold lives in the warehouse. The framework's last step writes it out as the consumer's format (for Hugging Face, `HfDatasetLayout` files and the card) and checks that no released set changed against the commit the consumer pins. Uploading is the consumer's own tool, the `hf` CLI, run as an Nx target; it prints the new commit, and moving a consumer's pin is a separate step. A Hugging Face dataset is a git repository: each upload is a commit, a consumer pins its 40-character id (or a tag), and old commits stay readable, so a pinned release never changes. Storage is Xet, which uploads only changed chunks, so re-uploading a growing file costs about its diff. The Hub reads Parquet, CSV/TSV, JSON/JSONL, Arrow and a few media formats, not SQLite, so gold is converted to parquet before upload; an elt destination that writes those files directly is elt #9310.

**Reproducible builds.** Bronze grows on every copy, so `build` reads it **as of a fixed point** (elt's as-of reading), and each release records that point with its rule versions. Deterministic means: the same as-of point and the same rule versions give the same bytes.

**The corpus as of the release.** Backlog items change and get deleted after an agent searched for them, and an edit (a close note naming the answer) can make an item match its query because of the answer. So the backlog is copied into bronze as a source with history (each item's text per change), and a release's corpus is the backlog **as of its cut-off**. A gold check lists every qrel whose answer item changed between the query's time and the cut-off, so the leak this leaves is measured, not hidden.

**Statistical power before slicing.** A split exists only if it can tell two systems apart. Each split declares a minimum number of queries, set by a power calculation over the paired bootstrap the eval already uses (the smallest nDCG difference worth detecting, at 80% power); `build` fails a split below it. A subset too small for dev and test (such as `similar`, 25 to 57 real queries a split today) has one held-out test split, and tuning uses cross-validation over the rest.

**Label quality is a gold check.** Pick-based labels are noisy (about 60% before the shown rule), and plumbing makes them reproducible, not correct. Gold checks: the share of shown picks per subset; and, before a publish to the paid judge, the judge's agreement with the labels on a fixed sample, graded once per release, against a declared lower bound. A release below the bound is not published.

## The agent-backlog search eval in this shape

```
bronze.sessions ─┐
bronze.steps ────┼─► silver.backlog_calls ─► silver.lookups ─┐
bronze.tool_calls┘                                            ├─► gold.queries ─┐
backlog.items ───────► silver.duplicate_pairs ────────────────┤                 ├─► publish: ezzabuzaid/agent-backlog-search
backlog.items ───────► gold.corpus ───────────────────────────┴─► gold.qrels ───┘
```

| Layer  | Tables                                                                                                                                                                                                                                                       | State             |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| Bronze | `sessions`, `steps`, `tool_calls` of every Claude Code session on the machine                                                                                                                                                                                | built (`extract`) |
| Silver | `backlog_calls` (rule: each agent-backlog call parsed: search, list or pick, query, flag, item, the ids its output printed), `lookups` (SQL: a search paired with the next pick, with the shown rule, time and session), `duplicate_pairs` (from item notes) | to build          |
| Gold   | `corpus(_id, title, text)`, `queries(_id, text, at, session, subset, split)`, `qrels(query-id, corpus-id, score, subset, split)`; subsets `search`, `similar`, `duplicate`, `similar-synthetic`, `duplicate-synthetic`                                       | to build          |

Commands, as Nx targets of `eval-dataset`:

| Command                           | Does                                                                                                                                                                                                                              |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npx nx run eval-dataset:extract` | copies the machine's Claude Code sessions into `apps/eval/dataset/output/raw/bronze.sqlite` (git-ignored; move it, never delete it). First run about 28 minutes and 7 GB; later runs read only changed sessions (about 1 minute). |
| `build` (to add)                  | bronze → silver → gold tables in the warehouse, then gold as a Hugging Face layout folder with its card                                                                                                                           |
| `synthesize` (to move)            | the paid step that writes synthetic queries; keeps its `estimate` gate and its model cache                                                                                                                                        |
| `publish`                         | `hf upload` of the folder `build` wrote (the existing `publish-snapshot` target); it prints the commit. Re-pinning the search eval costs a paid regrade, so it waits for Ezz's go                                                 |

The bronze file is backed up to the private dataset repo `ezzabuzaid/agent-backlog-search-raw` (unredacted; #9209 switches it to a redacted copy after elt #9208).

## Machinery

| Package                                | Gives                                                                                                                                                                                                                                                                                                                                    | Owner repo                                  |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `@eltjs/elt`, `@eltjs/elt-sqlite`      | sources and incremental copies with checkpoints; forgetting streams (no `emitsDeletes`) for a bronze that never deletes; derived datasets (`View`, `ComputedDataset` with a rule identity and fingerprint, `CompositeDataset`) refreshed after each commit; change logs for incremental refresh; as-of reading; failure isolation; watch | elt                                         |
| `@deepagents/trajectory`               | reads Claude Code and Codex sessions into ATIF trajectories; `Facts.toolCalls` (each call joined to its result); `walkSteps`                                                                                                                                                                                                             | deepagents                                  |
| `@agent-backlog/coding-agent-sessions` | the elt source over a trajectory store: streams `sessions`, `steps`, `tool_calls`; one group per session; never deletes                                                                                                                                                                                                                  | this repo, `packages/coding-agent-sessions` |
| `@zukhruf/evals`                       | the gold format: `TestCollection`, `Corpus`, `HfDatasetLayout` (Hugging Face configs and splits, parquet), the dataset card                                                                                                                                                                                                              | zukhruf                                     |
| `@zukhruf/fs`                          | `readFile(fileSystem, name)`, `DirFileSystem`                                                                                                                                                                                                                                                                                            | zukhruf                                     |
| `hf` CLI                               | `hf download` of a pinned commit, `hf upload`                                                                                                                                                                                                                                                                                            | Hugging Face                                |

## Known gaps, in fix order

Verified 2026-12-18 against source and with probes (reports `~/.claude/scratch/review/elt-asset-graph-gaps.md` and `trajectory-gaps-verified.md`). None blocks building; each blocks the moment named.

| Order | Item                                  | Gap                                                                                                                      | Blocks                                                                                  |
| ----- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| 1     | deepagents #9088                      | a session's change time ignores its subagent files, so bronze can miss a subagent-only change                            | bronze completeness                                                                     |
| 2     | elt #9248                             | derived datasets refresh in list order, not from their inputs                                                            | correctness when the list is out of order; until then, list each asset after its inputs |
| 3     | elt #9249                             | a computed dataset whose view input is missing deletes its rows and pays its rule again                                  | paid silver or gold rules                                                               |
| 4     | elt #9250                             | no data checks that fail a dataset and stop its dependents                                                               | the first publish                                                                       |
| 5     | deepagents #9087                      | a missing Claude Code folder lists zero sessions instead of failing                                                      | silent empty extracts                                                                   |
| later | elt #9253                             | no change log along a silver-to-gold chain: each refresh re-reads silver                                                 | cost                                                                                    |
| later | elt #9252                             | no partitions on derived datasets                                                                                        | per-day rebuilds and backfills                                                          |
| later | elt #9251                             | no lineage beyond a 1:1 key                                                                                              | tracing gold to bronze                                                                  |
| later | elt #9208                             | no redaction stage at ingestion                                                                                          | the redacted backup (#9209)                                                             |
| later | elt #9310                             | no destination writes Hugging Face dataset files (parquet per config and split, with the card)                           | conversion code after the pipeline                                                      |
| later | elt #9100                             | a stream schema cannot express a discriminated row                                                                       | type safety                                                                             |
| later | deepagents #9076, #9089, #9081, #9077 | full persisted outputs; entrypoint and run chain on a listing; per-agent call fields; listing reads 64 KB per transcript | other golds; speed                                                                      |

A gap found later is verified the same way (file and line, and a probe for behavior) and filed in the repo that owns it; it is never worked around in a host.

## Rules for every session

- Model a new dataset as assets in the three layers. Do not write a script that edits a published dataset.
- Bronze copies the source as it is and never deletes; choosing columns, parsing and pairing are silver.
- Put a rule that changes rows behind a rule version, so its asset and everything below it rebuild.
- A step that reads one input row and needs code (a shell grammar, a regex, a hash SQLite lacks) is a rule (`ComputedDataset`); a step that relates rows (pair, order, join, group, select) is SQL (`View`). A rule writes what a later SQL step needs as columns, so no SQL step calls code: `backlog_calls` stores each call's transcript, order, line and the item ids its output printed; `lookups` pairs each pick with the call before it (`LAG`) when that call is a search. Checked on 2026-12-18 against the old state machine on seven cases (search then pick, a list between, two picks, two searches, a pick alone, one line, an unprinted pick): same pairs, same shown values.
- Give each query its role once from its normalized text and its release from when it was first seen, store both, and declare each split as a selection over them with a minimum size.
- Gold uses the consumer's own format and names; publishing is a separate step, and a paid regrade waits for Ezz's go.
- Use elt for sources, copies and derived datasets; use `@zukhruf/evals` for gold; read sessions only through `@deepagents/trajectory`. A missing capability is filed in its owner repo, not built around in this repo.
- Never push while a long `node` run from the checkout is loading modules: the pre-push hook runs `npm ci` in place.
- Keep comments to a short reason the code cannot give, per `~/.claude/rules/comment.md`.

## Status

| Step                                                                                | State                            | Record                                          |
| ----------------------------------------------------------------------------------- | -------------------------------- | ----------------------------------------------- |
| A. trajectory gives tool calls with results, exports `walkSteps`                    | done                             | deepagents aefc4fc (7.118.0), a0b6f7a (7.119.0) |
| B. `coding-agent-sessions` source: `sessions`, `steps`, `tool_calls`; never deletes | done                             | 765e15c, 3af0dc6, 600b74f                       |
| C. `extract` into `bronze.sqlite`; backup uploaded                                  | done                             | c1c39ae; HF commit 957e01f                      |
| D. `build`: silver and gold tables                                                  | next                             | #8990                                           |
| E. `synthesize` in the new shape                                                    | to do                            | #8990                                           |
| F. delete the old builders and rewrite the README                                   | to do                            | #8990, closes #8991, #8992, #8993               |
| G. first release: `publish`, re-pin the search eval                                 | waits for Ezz's go and elt #9250 | #8990                                           |
