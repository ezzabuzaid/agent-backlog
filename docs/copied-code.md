# Copied code

Each entry is a piece of knowledge that two or more places hold as copies. Mirror each fix to the parts that an entry calls the same, in every copy, and name every copy's file in the commit message.

agent-backlog moved here from agent-plugin's `tools/agent-backlog` on 2026-12-04. google-tasks stayed in agent-plugin (`apps/personal/cli/google-tasks`), so C4 and M4 have one copy in each repo: a fix lands in both repos, and agent-plugin's `docs/copied-code.md` holds the same entries.

## C4: the keywords-only warning of a search

Source: `packages/search/src/keywords-only-warning.ts`. Copy: agent-plugin `packages/google-tasks-cache/src/search/keywords-only-warning.ts`.

The same parts: `KeywordsOnlyWarning`. The different parts: its `code` (`AGENT_BACKLOG_SIMILAR_BY_WORDS_ONLY` here), and since fc3b589 (#7495) its comment's no-vector clause: here 'no item has a vector yet', in google-tasks 'some tasks have no vector yet', because google-tasks still answers by words while any task lacks a vector (agent-plugin #7596 brings it to agent-backlog's rule). Backlog #5704 holds the trigger, a third consumer.

Since 2026-12-28 the fallback of `similar` is a copy too: `packages/search/src/backlog-search.ts` here, agent-plugin `packages/google-tasks-cache/src/search/task-search.ts`. The same parts: the read of `failures.get('meaning')`, the catch of `APICallError` and `RetryError` around the fused search, and the second search by words with the warning "The embedding model did not answer". Both catches go when zukhruf #11527 is released.

The Linux read rule of a secret (the systemd-creds read and `$CREDENTIALS_DIRECTORY`) is gone: agent-plugin `apps/coding/hooks/shell-guard/agent-shell.sh`, `packages/google-tasks-cache/src/search/openrouter-embedding-model.ts` `openRouterApiKey` and `tools/claude-pool`'s token store read each secret as an OS keyring item through `@zukhruf/keyring` (zukhruf #6350, agent-plugin a297298), which holds the rule once: the Keychain on macOS, the Secret Service on Linux. agent-plugin closed its entry S1 (#7544, 2026-12-07); this paragraph mirrors it (#7516).

## C5: the retrievers of a search by meaning

Source: `packages/search/src/search-retrievers.ts`. Copies: the retriever wiring in every system file of `apps/eval/search/src/systems/` that searches by meaning (`grep -l SqliteEmbeddingRetriever apps/eval/search/src/systems/*.ts` lists them). Those files are part of the capricious eval root (made in retrieval-eval 8395a51, here since #8172). A change to the wiring here is mirrored in each of them.

This entry held `QUERY_INSTRUCTION` with agent-plugin's google-tasks until #9458: the CLI and the eval now embed with `perplexity/pplx-embed-v1-0.6b`, which takes no instruction, so google-tasks now holds the only `QUERY_INSTRUCTION`. `RERANK_INSTRUCTION` in `apps/eval/search/src/systems/similar-reranked-backlog.ts` names the CLI's old task, in the form that its reranker reads.

## C6: every match of a keyword search

`packages/search/src/backlog-search.ts` `keywords()`, `apps/eval/search/src/systems/merged.ts` with `apps/eval/search/src/indexing/collection-index.ts` `passageCount` (the eval root, #7843; made in retrieval-eval 8395a51, here since #8172, when the promptfoo eval's two copies were deleted). A third copy, `apps/sqlite-bench/src/commands.ts`, left with the bench on 2026-12-17.

The same parts: count the rows of the vectorizer's passages table and pass that count as `topK` to `everyWord.retrieve`, since one passage is one item and a keyword search lists every match. The different part: the eval's copy runs one elt pass over its snapshot first and has no repository filter. Two places is strike 2. The fix belongs in `@zukhruf/retrieval` (zukhruf #5597: no way to ask a keyword retriever for every match), so #7527 waits on #5597 and both places switch when it ships.

## C10: the FTS5 query of an any-word match

Source: `@zukhruf/retrieval` `src/sqlite/sqlite-match.ts` (`OrMatch`, `ftsPhrases` and `termsOf`), zukhruf. Copy: `apps/eval/search/src/search/title-weight-match.ts` (`anyWord`, `ftsPhrases`, `queryTerms`), 2026-12-15, #8281 screen 1; `apps/eval/search/src/search/phrase-boost-match.ts` imports the copy's two helpers and holds no copy of its own. `TitleWeightMatch` takes its FTS5 query as an `expression`, OrMatch's `anyWord` or `phraseBoost` of `phrase-boost-match.ts`, and adds `weights: [titleWeight, 1]` to its hits.

The same parts: each white-space word of a text, or each keyword whole, is one FTS5 phrase with a `"` in it doubled, the phrases are joined by `OR`, every phrase is scored, and an empty query gives `'none'`. The different parts: `queryTerms` is `termsOf` renamed for the lint rule `zukhruf/no-of-suffix`, and `PhraseBoostMatch` adds the phrase and `NEAR(…, 10)` of the terms for two or more, scored 2N + 1. Since `@zukhruf/retrieval` 0.8.584 (ADR 0035, #8401) the package owns the score: a match gives `{ match, scored, weights? }` and the eval holds no bm25 SQL any more. The copy exists because the package keeps its quoting and term split private, so a match of another package cannot quote the terms. Interim rule: mirror every fix of the quoting or the term split in both, and name both files in the commit. The copy is deleted when the package exports its quoting and term split, or when the eval drops `phraseBoost` and `TitleWeightMatch` decorates `OrMatch`'s hits with the weights instead of rebuilding its query.

## C11: run the configurations of a search space and record what each costs

agent-plugin `apps/personal/skills/memory-curator/eval/run.ts` (the source, strike 1) and agent-plugin `apps/coding/skills/optimize/scripts/sweep.ts` with `sweep-store.ts` (the copy, written as littlebit `skills/improve-by-experiment` in littlebit 9a30fbf; moved in agent-plugin 008ef46 and 7fe381c). A third copy, agent-backlog `apps/sqlite-bench` (`bench.ts` `selected`, `experiment.ts` `runExperiment`), left with the bench on 2026-12-17.

The same parts: take the configurations of a `@zukhruf/search-space` space, build each one's setup from its `values`, time it, record the 1-minute `os.loadavg()` beside each time, and store one record per configuration keyed by its id. The different parts: memory-curator runs each configuration once in grid order, also selects by `--slice`, `--smoke` and `--sample`, and writes a TREC run file and a cost file per id; the optimize sweep runs a design's configurations in a seeded order, times each with `measure` (a timing experiment) or stores the score of each case (a quality experiment, with a decision rule it refuses to change), and stores one row per run; since agent-plugin 4845bd8 it also has `--smoke` (each configuration once on a subset, into its own table). Interim rule: mirror every fix of the same parts in both copies and name both files in the commit. A third consumer extracts them (#8114).

The old scripts of `apps/eval/dataset-builder` were deleted on 2026-12-22, so C13, C15, C16, C17, C18, C20, M7 and M8 are no longer in this ledger: each had one copy there. What stays of them is `apps/eval/search/src/hf-download.ts` (C18; the other two places are in capricious, `apps/scifact` and `packages/datasets/src/release/hf-download.ts`, which was this repo's `packages/datasets` until 2026-12-25 (#10139), so its extraction is due: #9648, zukhruf #9363; until then a fix goes to all three), `apps/eval/search/src/indexing/collection-index.ts` (M8) and `apps/eval/dataset-builder/src/silver/duplicate-notes.ts` (C20). The copy in `apps/eval/search` takes the Hub as an input since 2026-12-24, since only that project reads a local one.

## C14: the list of condition kinds in the schema

`packages/backlog-store/src/database/schema.ts`: the `kind` CHECK of `conditions` (the source, schema 8, ADR 0002) and of `condition_tombstones` (the copy, schema 9, ADR 0003, #8815 step 2a).

The same parts: `kind IN ('blocked-by', 'published', 'clean', 'until', 'decision')`. The different part: none. Interim rule: a new or renamed condition kind changes both CHECKs, and the domain's `ConditionInput` and `StoredCondition` unions, in one commit that names both. #8827 holds the trigger, a third place.

## M4: the stand-in for the embedding model

`packages/search/src/backlog-search.test.ts` and agent-plugin `packages/google-tasks-cache/src/search/task-search.test.ts`: `conceptModel`, and the function that gives the vector of a text: `embed` inside `conceptModel` here, `conceptOf` in the copy. The concepts are each test's own data. The different parts: the `modelId` of the stand-in, as each product has its own OpenRouter model, and the query, which only the copy reads after an instruction.

## M5: OpenRouter's embeddings endpoint in a test

`openRouter` in `packages/search/src/embedding-model.test.ts` and the endpoint in agent-plugin `packages/google-tasks-cache/src/search/openrouter-embedding-model.test.ts`. The same parts: an msw answer with one vector for each input, and a test that the body pins the host. The copy here came back with the OpenRouter model (#9458). Interim rule: mirror a change of the endpoint's shape in both files and name both in the commit.

## M6: choosing the backlog backend from AGENT_BACKLOG_URL

Source: `apps/cli/src/cli/command-layer.ts` (`openBacklog`). Copy: `apps/explorer/src/server/backlog-api.ts`, made 2026-12-04 for #7246 step 3.

The same parts: `AGENT_BACKLOG_URL` set (from the project's own startup env schema) gives `RemoteBacklog(url)` from `@agent-backlog/backlog-remote`; unset gives the local SQLite store (`BacklogRepository` over `getBacklogDirectory()`), with no fallback between them. The different part: the CLI also builds `LocalSearch` for the local path, while the explorer needs no search. Interim rule: mirror every fix in both copies and name both files in the commit. Backlog #7257 holds the trigger, a third consumer.

M9, the paired-bootstrap compare of two promptfoo providers, is no longer in this ledger: its copy `apps/eval/src/compare.ts` was deleted with the promptfoo eval on 2026-12-14 (#8172), and mteb keeps its source `recipes/compare-runs/compare.ts`. The eval now compares with `capricious compare`.

## M9: whether npm has a version in a range

Source: `packages/readiness/src/npm-registry.ts` (`NpmRegistry.check`). Copy: agent-plugin `apps/personal/skills/housekeeping/src/close-check.mjs` (`npmVersions`, `npmError`), made 2026-12-17 in agent-plugin 9b26bb7 (#8952), which reads it for an until condition that names `<package>@<range>`.

The same parts: run `npm view <package>@<range> version --json`, read a list answer and a single-string answer as the versions in the range, and read E404 as no version. The different part: the copy reports a failed read as an OPEN line of the duty list, where the source stores a check result. Rule of Three: strike 2, agent-plugin #8981 (`--event "a third consumer"`); mirror every fix in both copies and name both files in the commit.

## C19: the docs guide that update-docs follows

Source: zukhruf `docs/writing-package-docs.md` (as of 9f0d4534). Copies: elt `docs/writing-package-docs.md` (ledger: elt `docs/copied-docs-guide.md`) and `docs/writing-package-docs.md` here, which `.claude/update-docs.json` names as the guide.

The same parts: the whole guide. The different parts: here, each relative link to a zukhruf package, tool or ADR is a GitHub link to zukhruf, so it resolves; the rules still name `@zukhruf/*` and zukhruf examples.

This is the third copy (strike 3). Ezz chose it on 2026-12-20 over extracting the guide to one home now, and filed the extraction for later (elt #5620). Interim rule: mirror every fix in all three copies and name the three files in the commit.

## C21: the schema of an item and of a repository in the server's answer

Source: `packages/backlog-remote/src/operations.ts` (`repositorySummary`, which extends `gitRepository`; `backlogItem`; and the `readiness` of `evaluatedItem`). Copy: `apps/explorer/src/app/api.ts` (the `items` and `repositories` of `backlogResponse`), made 2026-12-24 for #10090, which parses the answer of `/api/backlog`.

The same parts: every field of an item and of a repository, with its type, its `nullable()` (`source`, `completedAtMs` and `lastItemUpdateMs`), its `nullish()` with the transform that reads a null as no link (`completedInto`) and its enum (`BACKLOG_KINDS`, `WORK_TYPES`, `BACKLOG_STATUSES` and `COMPLETED_INTO_KINDS` from `@agent-backlog/backlog`, and the four readiness values, which both files write out). Both strip an unknown field and do not refuse it. The different parts: the copy writes the fields inline, its item has the `readiness` of `evaluatedItem` but not its `conditions`, and it adds `databasePath`.

The copy exists because the strict lint rules ban a type assertion on fetched JSON, and `@agent-backlog/backlog-remote` exports only `RemoteBacklog`, `serveBacklog` and `ServerNotAnsweringError`: to export the schemas for this one host would shape the package by its first consumer. The compiler does not catch a missed mirror of a new optional field, which the copy then strips, nor of a new readiness value or a new `null`: a schema narrower than its `z.ZodType<BacklogResponse>` compiles, and then one such item makes the whole page fail to load. Interim rule: mirror every change of those schemas in both files and name both files in the commit. Backlog #10114 holds the trigger, a third consumer.

## C22: one host and a request budget for an OpenRouter embedding model

Source: agent-plugin `packages/google-tasks-cache/src/search/openrouter-embedding-model.ts`. Copy: `apps/eval/search/src/indexing/embedding-model.ts`, made 2026-12-24 in b178312 (#8281). agent-plugin's `docs/copied-code.md` holds the same entry as C23.

The same parts: both wrap `textEmbeddingModel` of `@openrouter/ai-sdk-provider` with `wrapEmbeddingModel`, and both hold two facts about OpenRouter. Hosts give different vectors for one text, so one pinned host makes them all, with no fallback. OpenRouter refuses a request whose texts together pass the model's context, so each request stays under it.

The different parts:

- The model and the host: `perplexity/pplx-embed-v1-0.6b` at `perplexity` here, `qwen/qwen3-embedding-8b` at `deepinfra` in google-tasks.
- The pin: `only` with `zdr: true` in both; in google-tasks the model id also names the host.
- The budget: at most 16 texts a request here (`overrideMaxEmbeddingsPerCall`), because each text is cut or a window; the AI SDK's byte limit per call, 32,000, in google-tasks.
- The dimensions: google-tasks sends `dimensions`; the copy sends none.
- The key: `OPENROUTER_API_KEY` alone here, that or the OS keyring in google-tasks.

The CLI is the third place since #9458: `embeddingModel` in `packages/search/src/embedding-model.ts` holds both facts, for the model and host of the eval. It is composed from settings of the AI SDK and the OpenRouter provider: `only` with `zdr: true`, the host in the model id, and the AI SDK's byte limit per call, 32,000. No shared code is extracted, because the eval is to import that model in place of its copy (#9458), which leaves two places.

Interim rule: mirror every change of the two facts in the three files and name them in the commit (#10147).

## C23: the lint of the dataset layout

Source: `apps/eval/dataset-builder/eslint.config.mjs`, the blocks whose messages start with `Dataset layout:`. Copy: semantic-layer `apps/eval/dataset-builder/eslint.config.mjs`, taken from 07076d8. The ledger there is `apps/eval/dataset-builder/docs/copied-code.md`.

The same parts: the selectors, globs and messages of those blocks, the list of elt's classes that declare a dataset, and the version of `eslint-plugin-boundaries`. The different part: the two blocks on tests stay here only, since they hold another ruling.

Interim rule: until zukhruf #9642 closes, make each change of a layout block in both configs and name both files in the commit. #9642 makes the layout a rule of `@zukhruf/eslint`; then both copies go.

## C24: the queries and the answers of a subset of the known duplicate pairs

Source: `apps/eval/dataset-builder/src/gold/duplicates/queries.ts` and `qrels.ts`, the views of the subset `duplicate`. Copies: `merged-later-queries.ts` and `merged-later-qrels.ts` in the same folder, the views of the subset `merged-later`, made 2026-12-25 for #9550.

The same parts: the columns `_id`, `text`, `at` and `reason` of the queries with what each one holds, and the columns and the SQL of the qrels. A query is an item that asks, with its title, when it was filed and `reason`; an answer is a kept pair with grade 1.

The different parts:

- The filter on `kind`, `merged` in place of `duplicate`, the name of the view, and the descriptions that name the subset or the kind.
- `queries.ts` has two more columns, `filed` and `proven`, the text for a judge from `gold_duplicates_filed_texts`. `merged-later-queries.ts` has no text for a judge.
- The SQL of the queries has another shape. `queries.ts` groups the pairs in a `WITH` clause and reads the two columns by subqueries, so that a read without them does not run the filed texts. `merged-later-queries.ts` joins the pairs to the items and groups the result.

The copies exist because each subset needs its own queries and qrels: `Subset` takes views and no filter, and a draft stops on a query with no answer in its subset. Interim rule: mirror every fix in both copies and name both files in the commit. Backlog #10338 holds the trigger, a third consumer.

## C26: the queries and the answers of a subset of the pairs for the check of a judge

Source: `apps/eval/dataset-builder/src/gold/duplicate-judge/built-queries.ts` and `built-qrels.ts`, the views of the subset `built`. Copies: `recorded-queries.ts` and `recorded-qrels.ts` in the same folder, the views of the subset `recorded`, made 2026-12-25 for #9550.

The same parts: the columns and the SQL, which renames the columns of a pairs table to those that `Subset` reads. The different parts: the pairs table (`gold_duplicate_judge_built_pairs`, `gold_duplicate_judge_recorded_pairs`), the name of the view, and the descriptions that name the subset.

It is no third copy of C24: there a query is a backlog item with its title, and the view joins, groups and dates the pairs of `silver_duplicate_pairs`; here a query is one pair, and its table holds every column already.

The copies exist because `Subset` takes a view of its own for each subset and no filter. Interim rule: mirror every fix in both copies and name both files in the commit. Backlog #10457 holds the trigger, a third consumer: the next subset, `worked-twice`. capricious #10456 is the gap in `Subset`.

## C29: the phrases that say an item ended in another item

Source: `apps/eval/dataset-builder/src/silver/duplicate-notes.ts` (the view `silver_duplicate_notes`). Copy: `apps/cli/src/cli/ended-in-note.ts` (`itemEndedIn`), made 2026-12-25 for #9808.

The same parts: the phrases (`duplicate of`, `dup of`, `same as`, `superseded`, `replaced`, `subsumed` or `covered by`, `merged`, `folded` or `subsumed into`, `subsumed` or `covered in`, each with `#N` after it) and the guards. A note counts when it opens its sentence, after no more than closing words, a date or a bracketed remark, or when its sentence starts with "Closed", has no "not" and names no other item before it. A possessive (`#N's`) is no note. The first such note counts. A full stop or a semicolon in a bracketed remark ends no sentence, so "CLOSED 2026-12-25 (session x; second read: a.md): Duplicate of #7354" is one sentence. The words of the remark stay, since the guards read them: "Closed by the sibling (#8), which was merged into #5" is no note. In a remark that is itself the note, they do end a sentence: "Closed (not urgent; duplicate of #682)" is a note.

The different parts:

- The copy gives the ID of the other item and not the kind. The CLI advises two commands, one for each kind, and the caller chooses; the dataset needs the kind (`same_work` or `taken_over`).
- The copy leaves out a note that names its own item, as no command can record it.
- The source is SQL over the whole backlog, and the copy is two regular expressions over one description.

The copy exists because the CLI must not import an evaluation app, and the source is a view that elt runs. On the 9,738 items of 2026-12-25 both name the same item in the same 65 descriptions. Interim rule: mirror every change of the phrases or the guards in both files and name both files in the commit. Backlog #10538 holds the trigger, a third consumer.

## C30: the SQL of a backlog store at schema 9

Source: `apps/cli/src/cli/schema-migration.test.ts`, `SCHEMA_9_SQL` with the `SCHEMA_8_SQL` in it. Copy: `apps/eval/dataset-builder/test/backlog-schema-9.sql`, made 2026-12-25 for #9808 from the `schema.ts` before ab9d105.

The same parts: each table, index, view and trigger of the schema, and `user_version` 9. Both make the same 41 rows of `sqlite_schema`, but for white space. The different parts: the copy is a file that the `sqlite3` program reads, since a test of that project imports neither a database library nor a file; the source makes `item_events` as schema 8 had it, drops it and makes it again; and each test adds its own items.

The copy exists because an item that the store of today files has a record of its text, so only an older store holds an item without one. Interim rule: a past schema does not change, so a difference between the two is a mistake; correct it in both files and name both in the commit. When the store no longer migrates from schema 9, delete both. The trigger is a third copy of the SQL of an older schema: then the older schemas get one home. A test that reads one of these two files adds no copy. Three tests use an older store: `schema-migration.test.ts` has the source in it, and `duplicate-judge.test.ts` and `filed-texts.test.ts` of `apps/eval/dataset-builder/test` both read `backlog-schema-9.sql`.

## C31: the form of a whole ticket that a judge reads

Source: `apps/eval/dataset-builder/src/gold/duplicate-judge/tickets.ts`, `heading` and `whole`. Copy: `apps/eval/dataset-builder/src/gold/duplicates/filed-texts.ts`, `heading` and `whole` in its SQL, made 2026-12-27 for #9550.

The same part: the form. `Repository: ` and the name of the repository, an empty line, the title, an empty line, the text.

The different parts:

- The source is a rule in TypeScript, and the copy is SQL.
- The `heading` of the source ends with the empty line; that of the copy does not.
- The source gives each ticket this form with the title and the text of `silver_filed_tickets`, and `proven` beside it. The copy gives it only to a proven ticket. For the others it also holds the rules that choose the parts: a ticket that asks has no text, a title loses a note that ends another ticket, and a text of today ends before its first later note. A part that is empty is left out with its empty line.

The copy exists because a gold dataset imports no other one, which ESLint checks. Interim rule: mirror every change of the form in both files and name both files in the commit. Backlog #11508 holds the trigger, a third consumer.

## C32: how a judge asks a model of the Claude plan

Source: `onClaudePlan` in `apps/eval/search/src/judges/claude-plan.ts`. Copy: the one judge file of a private repo, whose own ledger names this source.

The same parts: `effort: 'low'`, `concurrency: 8`, `maxRetries: 10`, the `fixed` sampling and `maxOutputTokens: 4096`. The different part: the copy uses the ready `claudeCode` provider, which says nothing when a run waits for a plan limit.

Interim rule: mirror a change of these settings there. A change of the effort or of `maxOutputTokens` makes each stored grade a new request, in both places. A third repo is the time to give them one home.
