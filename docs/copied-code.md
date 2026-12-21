# Copied code

Each entry is a piece of knowledge that two or more places hold as copies. Mirror each fix to the parts that an entry calls the same, in every copy, and name every copy's file in the commit message.

agent-backlog moved here from agent-plugin's `tools/agent-backlog` on 2026-12-04. google-tasks stayed in agent-plugin (`apps/personal/cli/google-tasks`), so C4, C5 and M4 have one copy in each repo: a fix lands in both repos, and agent-plugin's `docs/copied-code.md` holds the same entries. M3's copies are all in this repo.

## C4: the keywords-only warning of a search

Source: `packages/search/src/keywords-only-warning.ts`. Copy: agent-plugin `apps/personal/cli/google-tasks/src/search/keywords-only-warning.ts`.

The same parts: `KeywordsOnlyWarning`. The different parts: its `code` (`AGENT_BACKLOG_SIMILAR_BY_WORDS_ONLY` here), and since fc3b589 (#7495) its comment's no-vector clause: here 'no item has a vector yet', in google-tasks 'some tasks have no vector yet', because google-tasks still answers by words while any task lacks a vector (agent-plugin #7596 brings it to agent-backlog's rule). Backlog #5704 holds the trigger, a third consumer.

The OpenRouter embedding model and its key reader left agent-backlog when `--similar` moved to a llama.cpp server, so agent-plugin `apps/personal/cli/google-tasks/src/search/openrouter-embedding-model.ts` has no copy here any more.

The Linux read rule of a secret (the systemd-creds read and `$CREDENTIALS_DIRECTORY`) is gone: agent-plugin `apps/coding/hooks/shell-guard/agent-shell.sh`, `apps/personal/cli/google-tasks` `openRouterApiKey` and `tools/claude-pool`'s token store read each secret as an OS keyring item through `@zukhruf/keyring` (zukhruf #6350, agent-plugin a297298), which holds the rule once: the Keychain on macOS, the Secret Service on Linux. agent-plugin closed its entry S1 (#7544, 2026-12-07); this paragraph mirrors it (#7516).

## C5: the query side of a Qwen3 search

`packages/search/src/search-retrievers.ts`, agent-plugin `apps/personal/cli/google-tasks/src/search/task-search.ts` and `apps/eval/search/src/systems/`, the capricious eval root (made in retrieval-eval 8395a51, here since #8172; every system file that searches by meaning holds its own copy of the wiring and of `QUERY_INSTRUCTION`; `grep -l QUERY_INSTRUCTION apps/eval/search/src/systems/*.ts` lists them).

The same parts: `WrappableModel` as the type of the search's `model` option, and a `wrapEmbeddingModel` over it that puts `QUERY_INSTRUCTION` before each query. The different part: the task in `QUERY_INSTRUCTION`. The prefixing itself is extracted: this repo's copies call `@zukhruf/model-middleware`'s `embeddingInstructionMiddleware` (#8242, which closes #5733), and google-tasks' copy moves onto it with agent-plugin #8243. What stays copied is the wiring and the text of `QUERY_INSTRUCTION`, which each eval system holds so that its scores hold for the CLI's query: a change to the CLI's `QUERY_INSTRUCTION` is mirrored in each eval system file that `grep -l QUERY_INSTRUCTION apps/eval/search/src/systems/*.ts` lists.

## C6: every match of a keyword search

`packages/search/src/backlog-search.ts` `keywords()`, `apps/eval/search/src/systems/merged.ts` with `apps/eval/search/src/indexing/collection-index.ts` `passageCount` (the eval root, #7843; made in retrieval-eval 8395a51, here since #8172, when the promptfoo eval's two copies were deleted). A third copy, `apps/sqlite-bench/src/commands.ts`, left with the bench on 2026-12-17.

The same parts: count the rows of the vectorizer's passages table and pass that count as `topK` to `everyWord.retrieve`, since one passage is one item and a keyword search lists every match. The different part: the eval's copy runs one elt pass over its snapshot first and has no repository filter. Two places is strike 2. The fix belongs in `@zukhruf/retrieval` (zukhruf #5597: no way to ask a keyword retriever for every match), so #7527 waits on #5597 and both places switch when it ships.

## C10: the FTS5 query of an any-word match

Source: `@zukhruf/retrieval` `src/sqlite/sqlite-match.ts` (`OrMatch`, `ftsPhrases` and `termsOf`), zukhruf. Copy: `apps/eval/search/src/search/title-weight-match.ts` (`anyWord`, `ftsPhrases`, `queryTerms`), 2026-12-15, #8281 screen 1; `apps/eval/search/src/search/phrase-boost-match.ts` imports the copy's two helpers and holds no copy of its own. `TitleWeightMatch` takes its FTS5 query as an `expression`, OrMatch's `anyWord` or `phraseBoost` of `phrase-boost-match.ts`, and adds `weights: [titleWeight, 1]` to its hits.

The same parts: each white-space word of a text, or each keyword whole, is one FTS5 phrase with a `"` in it doubled, the phrases are joined by `OR`, every phrase is scored, and an empty query gives `'none'`. The different parts: `queryTerms` is `termsOf` renamed for the lint rule `zukhruf/no-of-suffix`, and `PhraseBoostMatch` adds the phrase and `NEAR(…, 10)` of the terms for two or more, scored 2N + 1. Since `@zukhruf/retrieval` 0.8.584 (ADR 0035, #8401) the package owns the score: a match gives `{ match, scored, weights? }` and the eval holds no bm25 SQL any more. The copy exists because the package keeps its quoting and term split private, so a match of another package cannot quote the terms. Interim rule: mirror every fix of the quoting or the term split in both, and name both files in the commit. The copy is deleted when the package exports its quoting and term split, or when the eval drops `phraseBoost` and `TitleWeightMatch` decorates `OrMatch`'s hits with the weights instead of rebuilding its query.

## C11: run the configurations of a search space and record what each costs

agent-plugin `apps/personal/skills/memory-curator/eval/run.ts` (the source, strike 1) and agent-plugin `apps/coding/skills/optimize/scripts/sweep.ts` with `sweep-store.ts` (the copy, written as littlebit `skills/improve-by-experiment` in littlebit 9a30fbf; moved in agent-plugin 008ef46 and 7fe381c). A third copy, agent-backlog `apps/sqlite-bench` (`bench.ts` `selected`, `experiment.ts` `runExperiment`), left with the bench on 2026-12-17.

The same parts: take the configurations of a `@zukhruf/search-space` space, build each one's setup from its `values`, time it, record the 1-minute `os.loadavg()` beside each time, and store one record per configuration keyed by its id. The different parts: memory-curator runs each configuration once in grid order, also selects by `--slice`, `--smoke` and `--sample`, and writes a TREC run file and a cost file per id; the optimize sweep runs a design's configurations in a seeded order, times each with `measure` (a timing experiment) or stores the score of each case (a quality experiment, with a decision rule it refuses to change), and stores one row per run; since agent-plugin 4845bd8 it also has `--smoke` (each configuration once on a subset, into its own table). Interim rule: mirror every fix of the same parts in both copies and name both files in the commit. A third consumer extracts them (#8114).

## C13: the columns of the dataset that both eval projects read

`apps/eval/dataset/src/dataset/cards.ts` (`HISTORY`: the parquet schema of `item-history.parquet` that `writeItemHistory` writes) and `apps/eval/search/src/search/item-history.ts` (its zod row), 2026-12-16, #8780; the lookup query columns left the card with #9035, so `apps/eval/search/src/search/lookup-query.ts` (`lookupQuery.fields`) is their one declaration.

The same parts: an item-history row holds `_id`, `created_at_ms` and `events` of `{ session, at_ms }`. A copy by design, not a Rule of Three wait: Ezz ruled on 2026-12-16 that the two projects share no code and meet only at the Hugging Face dataset, whose parquet schema types these columns (the producer, `@zukhruf/evals` ranking ADR 0023) while the search root checks each row it reads (the consumer). A change to a column changes both in one commit. The different part: until #8797 re-pins the search eval, `item-history.ts` reads the `item-history.jsonl` of `fa8776b`.

## C14: the list of condition kinds in the schema

`packages/backlog-store/src/database/schema.ts`: the `kind` CHECK of `conditions` (the source, schema 8, ADR 0002) and of `condition_tombstones` (the copy, schema 9, ADR 0003, #8815 step 2a).

The same parts: `kind IN ('blocked-by', 'published', 'clean', 'until', 'decision')`. The different part: none. Interim rule: a new or renamed condition kind changes both CHECKs, and the domain's `ConditionInput` and `StoredCondition` unions, in one commit that names both. #8827 holds the trigger, a third place.

## C15: the list of the lookup qrels files

`apps/eval/dataset/src/builders/shown-lookups.ts` (`FILES`, the source) and `apps/eval/dataset/src/builders/lookup-context.ts` (`QRELS`, the copy), recorded 2026-12-17.

The same parts: `['search', 'similar']` × `['dev', 'test', 'fresh']` as `qrels/${subset}/${split}.jsonl`, in that order. The different parts: the name of the constant, and what each script does with the files: shown-lookups filters each file's rows in place, lookup-context reads every file's query ids as the judged lookups. Interim rule: mirror every fix in both copies and name both files in the commit. #9006 waits on #8990: its step F deletes both copies with the old builders and closes #9006 as obsolete.

## C16: the rows of a JSONL file with its trailing line break kept

`apps/eval/dataset/src/builders/shown-lookups.ts` (the source) and `apps/eval/dataset/src/builders/lookup-context.ts` (the copy, in its loop over `QUERIES`), recorded 2026-12-17.

The same parts: split the file's text on `'\n'`, read `lines.at(-1) === ''` as the file's last line break, drop that empty last entry from the rows, and write the rows back joined by `'\n'` with a last line break only when the file had one. The different parts: shown-lookups groups the rows by why each one is kept or dropped, and writes no last line break when no row is kept; lookup-context keeps only judged rows, adds each one's search context, and writes the last line break whenever the file had one. Interim rule: mirror every fix in both copies and name both files in the commit. #9007 waits on #8990: its step F deletes both copies with the old builders and closes #9007 as obsolete.

## C17: the written corpus.jsonl is the snapshot's to the byte

`apps/eval/dataset/src/builders/fresh-collections.ts` (the source) and `apps/eval/dataset/src/builders/synthetic-collections.ts` (the copy), recorded 2026-12-17.

The same parts: after the writes, read `corpus.jsonl` from the written folder, compare it with `Buffer.equals` to the pinned revision's `corpus.jsonl`, and throw `${repo}/corpus.jsonl is not the snapshot's corpus.jsonl.` when they differ, so publishing the folder as an update changes no file of the dataset. The different parts: fresh-collections reads the snapshot's bytes at the check, and its layout writes wrote the corpus; synthetic-collections reads the snapshot's bytes once, writes them to the folder before its subsets, and checks against those bytes. Interim rule: mirror every fix in both copies and name both files in the commit. #9008 waits on #8990: its step F deletes both copies with the old builders and closes #9008 as obsolete.

## C18: read a Hugging Face repository at a commit through `hf download`

`apps/eval/dataset/src/dataset/hf-download.ts` (the source) and `apps/eval/search/src/hf-download.ts` (the copy), recorded 2026-12-17, #9027.

The same parts: `hfDownload(repo, revision, include)` runs `hf download <name> --repo-type <type> --revision <commit> --include <glob>… --format quiet` with `execFile` (no shell, no `--local-dir`), and reads the folder it prints with `new DirFileSystem(folder)` of `@zukhruf/fs` (fs ADR 0018). The different part: the comment that names the other copy. The two eval projects share no code (C13), so each holds its own. Interim rule: mirror every fix in both copies and name both files in the commit. A third place exists in another repo: capricious `apps/scifact/src/collections/scifact.ts` (found 2026-12-18), so the extraction is due: zukhruf #9363.

## M3: run the agent-backlog CLI in a child with its own HOME

Seven test files in `apps/cli/src/cli/` copy `agentBacklog` and `gitRepository`: `add`, `conditions`, `errors`, `readiness`, `schema-migration`, `search` and `serve` (each `*.test.ts`). The different parts: `readiness.test.ts` runs the CLI with `execFile`, `--json` on each command and a fake npm registry as `npm_config_registry`; `serve.test.ts` passes the server URL as `AGENT_BACKLOG_URL`, where the others remove `AGENT_BACKLOG_URL` from the environment; all but `readiness.test.ts` use `spawnSync`. The third place passed long ago, so the extraction is due: backlog #4210 moves them into a module named for its domain (not a `src/testing/` folder).

## M4: the stand-in for the embedding model

`packages/search/src/backlog-search.test.ts` and agent-plugin `apps/personal/cli/google-tasks/src/search/task-search.test.ts`: `conceptModel` and `conceptOf`. The concepts are each test's own data. The different part: the `provider` and `modelId` of the stand-in (`llama.cpp.embedding` and `Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0` here, the OpenRouter model in the copy).

M5, the OpenRouter embeddings endpoint and the routing tests of the model, is no longer in this ledger: its copy here was deleted with the OpenRouter model, and google-tasks keeps its file.

## M6: choosing the backlog backend from AGENT_BACKLOG_URL

Source: `apps/cli/src/cli/command-layer.ts` (`openBacklog`). Copy: `apps/explorer/src/server/backlog-api.ts`, made 2026-12-04 for #7246 step 3.

The same parts: `AGENT_BACKLOG_URL` set (from the project's own startup env schema) gives `RemoteBacklog(url)` from `@agent-backlog/backlog-remote`; unset gives the local SQLite store (`BacklogRepository` over `getBacklogDirectory()`), with no fallback between them. The different part: the CLI also builds `LocalSearch` for the local path, while the explorer needs no search. Interim rule: mirror every fix in both copies and name both files in the commit. Backlog #7257 holds the trigger, a third consumer.

## M8: the eval's model cache location

`apps/eval/search/src/indexing/collection-index.ts` (the source) and `apps/eval/dataset/src/synthetic/model.ts` (the copy, 2026-12-14, #8214): `output/cache/model-cache.sqlite`, table `model_cache`, through a `ModelCacheStore` of `@zukhruf/model-middleware` over a `SqliteDatabase` of `@zukhruf/database` (since 2026-12-18, #9070: zukhruf's move-model-cache-to-database codemod; the store makes its table at its first operation).

The same parts: the file name under the project's `output/cache/`, the table and the store, so a re-run pays for no answer it has. The different part: since 2026-12-16 (#8778) each project has its own file, `apps/eval/search/output/cache/model-cache.sqlite` (vectors and reranker scores) and `apps/eval/dataset/output/cache/model-cache.sqlite` (the synthetic queries' generations), the second begun as a copy of the first. Interim rule: a change of the file name, the table or the store is made in both files, and the commit names both. #8247 holds the trigger, a third consumer.

## M7: the tool calls of a Claude Code transcript with their results

`apps/eval/dataset/src/sources/agent-searches/bash-calls.ts` (the walk over `step.tool_calls`) and agent-plugin `apps/personal/skills/housekeeping/src/session.mjs` (`toolCalls`), made 2026-12-07 in f28552e.

The same parts: walk a `@deepagents/trajectory` trajectory's main steps and each subagent trajectory's steps, and join every `step.tool_calls` entry to the `step.observation.results` entry whose `source_call_id` is its `tool_call_id`, keeping only calls that have a result. The different part: the eval keeps each Bash call in order as its command, its result's text and its step's time (`at`; a step with no time throws), to check that a search printed the item an agent then picked and to give each lookup the time of its search (#8281); housekeeping keeps every tool with its input, cwd, times and result detail. On 2026-12-10 the eval's copy moved to retrieval-eval `apps/agent-backlog/src/build/` (459d6e2; since eb8b871 the walk is in `agent-searches.ts`), and on 2026-12-14 that root came back here as `apps/eval` and the promptfoo eval's `build-tests.ts` was deleted (#8172), so two copies remain. Interim rule: mirror every fix in both copies and name both files in the commit. The trigger fired on 2026-12-18: deepagents #7526 shipped the reader (`Facts.toolCalls`, and `walkSteps` is exported, @deepagents/trajectory 7.119.0), and `packages/coding-agent-sessions` already uses both. #7532 switches the housekeeping copy; the eval copy goes when #8990's `build` reads the bronze `tool_calls` stream.

M9, the paired-bootstrap compare of two promptfoo providers, is no longer in this ledger: its copy `apps/eval/src/compare.ts` was deleted with the promptfoo eval on 2026-12-14 (#8172), and mteb keeps its source `recipes/compare-runs/compare.ts`. The eval now compares with `capricious compare`.

## M9: whether npm has a version in a range

Source: `packages/readiness/src/npm-registry.ts` (`NpmRegistry.check`). Copy: agent-plugin `apps/personal/skills/housekeeping/src/close-check.mjs` (`npmVersions`, `npmError`), made 2026-12-17 in agent-plugin 9b26bb7 (#8952), which reads it for an until condition that names `<package>@<range>`.

The same parts: run `npm view <package>@<range> version --json`, read a list answer and a single-string answer as the versions in the range, and read E404 as no version. The different part: the copy reports a failed read as an OPEN line of the duty list, where the source stores a check result. Rule of Three: strike 2, agent-plugin #8981 (`--event "a third consumer"`); mirror every fix in both copies and name both files in the commit.

## C19: the docs guide that update-docs follows

Source: zukhruf `docs/writing-package-docs.md` (as of 9f0d4534). Copies: elt `docs/writing-package-docs.md` (ledger: elt `docs/copied-docs-guide.md`) and `docs/writing-package-docs.md` here, which `.claude/update-docs.json` names as the guide.

The same parts: the whole guide. The different parts: here, each relative link to a zukhruf package, tool or ADR is a GitHub link to zukhruf, so it resolves; the rules still name `@zukhruf/*` and zukhruf examples.

This is the third copy (strike 3). Ezz chose it on 2026-12-20 over extracting the guide to one home now, and filed the extraction for later (elt #5620). Interim rule: mirror every fix in all three copies and name the three files in the commit.

## C20: the duplicate-note regular expression

`apps/eval/dataset/src/sources/duplicate-notes.ts` (the source) and `apps/eval/dataset/src/silver/duplicate-notes.ts` (the copy), recorded 2026-12-21 (#9548).

The same parts: the regular expression `DUPLICATE_NOTE` (duplicate of, dup of, same as, supersedes or superseded by, merged or folded into, subsumed by, replaced by, covered by; not a possessive, not "not covered by"). The different parts: the source pairs the items in memory for the old builders; the copy is an elt rule that writes the named id of every bronze item, and the view `silver_duplicate_pairs` decides kept and its reason. Interim rule: mirror every fix in both copies and name both files in the commit. Step F of #8990 deletes the source with the old builders, which ends the copy.
