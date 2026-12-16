# Copied code

Each entry is a piece of knowledge that two places hold as copies. Mirror each fix to the parts that an entry calls the same, in every copy, and name every copy's file in the commit message.

agent-backlog moved here from agent-plugin's `tools/agent-backlog` on 2026-12-04. google-tasks stayed in agent-plugin (`tools/google-tasks`), so C4, C5 and M4 have one copy in each repo: a fix lands in both repos, and agent-plugin's `docs/copied-code.md` holds the same entries. M3's two copies are both in this repo.

## C4: the keywords-only warning of a search

Source: `packages/search/src/keywords-only-warning.ts`. Copy: agent-plugin `tools/google-tasks/src/search/keywords-only-warning.ts`.

The same parts: `KeywordsOnlyWarning`. The different parts: its `code` (`AGENT_BACKLOG_SIMILAR_BY_WORDS_ONLY` here), and since fc3b589 (#7495) its comment's no-vector clause: here 'no item has a vector yet', in google-tasks 'some tasks have no vector yet', because google-tasks still answers by words while any task lacks a vector (agent-plugin #7596 brings it to agent-backlog's rule). Backlog #5704 holds the trigger, a third consumer.

The OpenRouter embedding model and its key reader left agent-backlog when `--similar` moved to a llama.cpp server, so agent-plugin `tools/google-tasks/src/search/openrouter-embedding-model.ts` has no copy here any more.

The Linux read rule of a secret: the credential name is `<service>.<account>` (the Keychain's pair). 1) If `CREDENTIALS_DIRECTORY` is set and `<dir>/<name>` exists, its content is the value. 2) Else read `~/.config/credstore.encrypted/<name>` (missing means not set) and pipe its bytes on stdin to `systemd-creds --user decrypt --name=<name> - -`; its stdout is the value. Never a secret in argv; every other error propagates. Three copies hold this rule, all in agent-plugin: `tools/google-tasks` `openRouterApiKey`, `hooks/shell-guard/agent-shell.zsh` (the Nx cache credentials) and `tools/claude-pool` `token-file.ts`. The shared secret package that would hold it once is #6350, deferred by Ezz. Until then mirror every fix of the rule in all three copies and name each copy's file in the commit message.

## C5: the query side of a Qwen3 search

`packages/search/src/search-retrievers.ts`, agent-plugin `tools/google-tasks/src/search/task-search.ts` and `apps/eval/search/src/systems/`, the capricious eval root (made in retrieval-eval 8395a51, here since #8172; every system file that searches by meaning holds its own copy of the wiring and of `QUERY_INSTRUCTION`; `grep -l QUERY_INSTRUCTION apps/eval/search/src/systems/*.ts` lists them).

The same parts: `WrappableModel` as the type of the search's `model` option, and a `wrapEmbeddingModel` over it that puts `QUERY_INSTRUCTION` before each query. The different part: the task in `QUERY_INSTRUCTION`. The prefixing itself is extracted: this repo's copies call `@zukhruf/model-middleware`'s `embeddingInstructionMiddleware` (#8242, which closes #5733), and google-tasks' copy moves onto it with agent-plugin #8243. What stays copied is the wiring and the text of `QUERY_INSTRUCTION`, which each eval system holds so that its scores hold for the CLI's query: a change to the CLI's `QUERY_INSTRUCTION` is mirrored in each eval system file that `grep -l QUERY_INSTRUCTION apps/eval/search/src/systems/*.ts` lists.

## C6: every match of a keyword search

`packages/search/src/backlog-search.ts` `keywords()`, `apps/eval/search/src/systems/merged.ts` with `apps/eval/search/src/indexing/collection-index.ts` `passageCount` (the eval root, #7843; made in retrieval-eval 8395a51, here since #8172, when the promptfoo eval's two copies were deleted), and since 2026-12-13 `apps/sqlite-bench/src/commands.ts` (the capture's `list --search`).

The same parts: count the rows of the vectorizer's passages table and pass that count as `topK` to `everyWord.retrieve`, since one passage is one item and a keyword search lists every match. The different part: the eval's copy runs one elt pass over its snapshot first and has no repository filter. Three places is strike 3, but the fix belongs in `@zukhruf/retrieval` (zukhruf #5597: no way to ask a keyword retriever for every match), so #7527 waits on #5597 and every place switches when it ships. sqlite-bench's copy also applies the CLI's repository filter (C7) and opens the index without a pass.

## C7: the filter of a backlog search

`packages/search/src/backlog-search.ts` `filterOf` (the source) and `apps/sqlite-bench/src/commands.ts` `filterOf` (the copy, 2026-12-13, the sqlite-bench pilot).

The same parts: the `BacklogFilters` of a search become the `Filter` on the metadata that each passage carries. The different part: none. The copy exists because `filterOf` is private and the search has no keyword read without its pass (#8103); when #8103 ships, the copy goes.

## C9: when a published or clean check is stale

`packages/readiness/src/condition-evaluator.ts` `isStale` (the source: 10 minutes for npm, 1 minute for git) and `apps/sqlite-bench/src/sample.ts` (the copy, in SQL, 2026-12-13).

The same parts: the two windows. The copy picks only items whose checks are current at the capture's frozen clock, so the capture runs no `npm view` or `git status`. It goes when the evaluator takes its checkers from its caller (#8102).

## C10: the FTS5 query of an any-word match

Source: `@zukhruf/retrieval` `src/sqlite/sqlite-match.ts` (`OrMatch`, `ftsPhrases` and `termsOf`), zukhruf. Copy: `apps/eval/search/src/search/title-weight-match.ts` (`anyWord`, `ftsPhrases`, `queryTerms`), 2026-12-15, #8281 screen 1; `apps/eval/search/src/search/phrase-boost-match.ts` imports the copy's two helpers and holds no copy of its own. `TitleWeightMatch` takes its FTS5 query as an `expression`, OrMatch's `anyWord` or `phraseBoost` of `phrase-boost-match.ts`, and adds `weights: [titleWeight, 1]` to its hits.

The same parts: each white-space word of a text, or each keyword whole, is one FTS5 phrase with a `"` in it doubled, the phrases are joined by `OR`, every phrase is scored, and an empty query gives `'none'`. The different parts: `queryTerms` is `termsOf` renamed for the lint rule `zukhruf/no-of-suffix`, and `PhraseBoostMatch` adds the phrase and `NEAR(…, 10)` of the terms for two or more, scored 2N + 1. Since `@zukhruf/retrieval` 0.8.584 (ADR 0035, #8401) the package owns the score: a match gives `{ match, scored, weights? }` and the eval holds no bm25 SQL any more. The copy exists because the package keeps its quoting and term split private, so a match of another package cannot quote the terms. Interim rule: mirror every fix of the quoting or the term split in both, and name both files in the commit. The copy is deleted when the package exports its quoting and term split, or when the eval drops `phraseBoost` and `TitleWeightMatch` decorates `OrMatch`'s hits with the weights instead of rebuilding its query.

## C11: run the configurations of a search space and record what each costs

agent-plugin `skills/memory-curator/eval/run.ts` (the source, strike 1) and `apps/sqlite-bench/src/bench.ts` `selected` with `apps/sqlite-bench/src/experiment.ts` `runExperiment` (the copy, 2026-12-13, step 3 of the SQLite pilot).

The same parts: take the configurations of a `@zukhruf/search-space` space that `--ids` names (comma-separated), build each one's setup from its `values`, time it with `performance.now`, record the 1-minute `os.loadavg()` beside each time, record a configuration that fails with its values and go on with the next one, take medians with `@zukhruf/statistics` `Linear` at 0.5 (numpy's median), and write one record per configuration keyed by `configuration.id`. The different parts: memory-curator runs each configuration once in grid order, also selects by `--slice`, `--smoke` and `--sample`, records the load average once per configuration, catches any error, and writes a TREC run file and a cost file per id. sqlite-bench runs one warm-up pass and then R repeats of each configuration in one order that `defaultRng(seed).shuffle` draws over (configuration × repeat), records the load average per pass, takes an id or its first characters, always adds the baseline, rejects a configuration only on an oracle mismatch (any other error stops the run), and merges one `out/results.jsonl` line per id beside a markdown table. Interim rule: mirror every fix of the same parts in both copies and name both files in the commit. A third consumer extracts them (#8114).

Third copy (2026-12-16): agent-plugin `skills/optimize/scripts/sweep.ts` with `sweep-store.ts` (written as littlebit `skills/improve-by-experiment` in littlebit 9a30fbf; moved in agent-plugin 008ef46). It runs a design's configurations in a seeded order, times each with `measure`, records the 1-minute load average beside each response, and stores one row per run. Strike 3: the extraction is due (#8114).

## C12: the agent-backlog commands of a Bash line

`apps/eval/dataset/src/agent-searches.ts` (the source) and `apps/sqlite-bench/src/weights.ts` (the copy): `backlogCommands`, both written by #8104 on 2026-12-16, when the two copies of C8 (`simpleCommands` and `parsed` on shell-quote) moved onto `@zukhruf/shell`; and `commandOf` with `NOUNS`, and `flagValue`, since the CLI moved to its noun-verb grammar (CLI ADR 0004, #8815, 2026-12-17). Each file keeps one `ShellParser` for its process, from `await ShellParser.load()`, which compiles the `main.wasm` of the sh-syntax that `@zukhruf/shell` installs (#8802; `@zukhruf/shell` ADR 0007), so neither app declares `sh-syntax` or takes the `DOM` lib.

The same parts: `shell.parse(line, 'bash').walk({ cwd: null, home: null, environment: { variables: new Map(), rest: 'unknown' } })`, since a transcript's start environment is not known (`@zukhruf/shell` ADR 0010); keep the `ProgramCommand` items whose name is `agent-backlog` (also behind a wrapper such as npx), and keep the ones yielded before a `ShellSyntaxError`. `commandOf` reads both grammars, because the transcripts before #8815 hold the old words and the ones after hold the new: a first word that is not a noun (`items`, `conditions`, `repos`) is the old verb (`list`, `show`); a noun with a verb is `<noun> <verb>`; a noun alone, or before an option, is `<noun> list`. `flagValue` reads `--flag <value>` and `--flag=<value>`. This is a reader of recorded history, not an alias of the CLI. The different part: what each reads from a command. The eval reads a search (`list --search|--similar` before, `items list -q|--query|--similar` after) and a pick of an item ID (`show`, `update`, `done`, `reopen`, `remove`, `wait`, `ask` or `decide <id>` before; `items inspect|update|complete|reopen|delete <id>` or `conditions add <id>` after). The bench counts each command under the name of its capture (`commands.ts` `COMMANDS`): the new words map onto the old names (`items inspect` is `show`, `items create` is `add`, `items complete` is `done`, `items list -q|--query` is `list --search`, `conditions list --kind decision` is `decisions`). Interim rule: mirror every fix in both copies and name both files in the commit. Extract at a third consumer (#8735).

## C13: the columns of the dataset that both eval projects read

`apps/eval/dataset/src/cards.ts` (`LOOKUP_QUERY`, `HISTORY`: the features the card declares) and `apps/eval/search/src/search/lookup-query.ts` (`lookupQuery.features`) with `apps/eval/search/src/search/item-history.ts` (its zod row), 2026-12-16, #8780.

The same parts: a lookup query row holds `text`, `at` and `session` as strings; an item-history row holds `_id`, `created_at_ms` and `events` of `{ session, at_ms }`. A copy by design, not a Rule of Three wait: Ezz ruled on 2026-12-16 that the two projects share no code and meet only at the Hugging Face dataset, whose card declares these features (the producer) while the search root checks each row it reads (the consumer). A change to a column changes both in one commit, and the card is the record a reader of the dataset sees.

## C14: the list of condition kinds in the schema

`packages/backlog-store/src/database/schema.ts`: the `kind` CHECK of `conditions` (the source, schema 8, ADR 0002) and of `condition_tombstones` (the copy, schema 9, ADR 0003, #8815 step 2a).

The same parts: `kind IN ('blocked-by', 'published', 'clean', 'until', 'decision')`. The different part: none. Interim rule: a new or renamed condition kind changes both CHECKs, and the domain's `ConditionInput` and `StoredCondition` unions, in one commit that names both. #8827 holds the trigger, a third place.

## M3: run the agent-backlog CLI in a child with its own HOME

Both copies are in this package: `apps/cli/src/cli/add.test.ts` (`agentBacklog` and `gitRepository`, with `spawnSync`) and `apps/cli/src/cli/readiness.test.ts` (the same two helpers with `execFile`, `--json` on each command, and a fake npm registry as `npm_config_registry`). Backlog #4210 tracks the move to `apps/cli/src/testing/` when a third test file needs them.

## M4: the stand-in for the embedding model

`packages/search/src/backlog-search.test.ts` and agent-plugin `tools/google-tasks/src/search/task-search.test.ts`: `conceptModel` and `conceptOf`. The concepts are each test's own data. The different part: the `provider` and `modelId` of the stand-in (`llama.cpp.embedding` and `Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0` here, the OpenRouter model in the copy).

M5, the OpenRouter embeddings endpoint and the routing tests of the model, is no longer in this ledger: its copy here was deleted with the OpenRouter model, and google-tasks keeps its file.

## M6: choosing the backlog backend from AGENT_BACKLOG_URL

Source: `apps/cli/src/cli/command-layer.ts` (`openBacklog`). Copy: `apps/explorer/src/server/backlog-api.ts`, made 2026-12-04 for #7246 step 3.

The same parts: `AGENT_BACKLOG_URL` set (from the project's own startup env schema) gives `RemoteBacklog(url)` from `@agent-backlog/backlog-remote`; unset gives the local SQLite store (`BacklogRepository` over `getBacklogDirectory()`), with no fallback between them. The different part: the CLI also builds `LocalSearch` for the local path, while the explorer needs no search. Interim rule: mirror every fix in both copies and name both files in the commit. Backlog #7257 holds the trigger, a third consumer.

## M8: the eval's model cache location

`apps/eval/search/src/indexing/collection-index.ts` (the source) and `apps/eval/dataset/src/synthetic-queries.ts` (the copy, 2026-12-14, #8214): `output/cache/model-cache.sqlite`, table `model_cache`, through a `SqliteModelCacheStore` of `@zukhruf/model-middleware`.

The same parts: the file name under the project's `output/cache/`, the table and the store, so a re-run pays for no answer it has. The different part: since 2026-12-16 (#8778) each project has its own file, `apps/eval/search/output/cache/model-cache.sqlite` (vectors and reranker scores) and `apps/eval/dataset/output/cache/model-cache.sqlite` (the synthetic queries' generations), the second begun as a copy of the first. Interim rule: a change of the file name, the table or the store is made in both files, and the commit names both. #8247 holds the trigger, a third consumer.

## M7: the tool calls of a Claude Code transcript with their results

`apps/eval/dataset/src/agent-searches.ts` (the walk over `step.tool_calls`) and agent-plugin `skills/housekeeping/scripts/lib/session.mjs` (`toolCalls`), made 2026-12-07 in f28552e.

The same parts: walk a `@deepagents/trajectory` trajectory's main steps and each subagent trajectory's steps, and join every `step.tool_calls` entry to the `step.observation.results` entry whose `source_call_id` is its `tool_call_id`, keeping only calls that have a result. The different part: the eval keeps each Bash call in order as its command, its result's text and its step's time (`at`; a step with no time throws), to check that a search printed the item an agent then picked and to give each lookup the time of its search (#8281); housekeeping keeps every tool with its input, cwd, times and result detail. On 2026-12-10 the eval's copy moved to retrieval-eval `apps/agent-backlog/src/build/` (459d6e2; since eb8b871 the walk is in `agent-searches.ts`), and on 2026-12-14 that root came back here as `apps/eval` and the promptfoo eval's `build-tests.ts` was deleted (#8172), so two copies remain. Interim rule: mirror every fix in both copies and name both files in the commit. Backlog #7532 holds the trigger: a third consumer, or deepagents #7526 shipping a reader that both switch to.

M9, the paired-bootstrap compare of two promptfoo providers, is no longer in this ledger: its copy `apps/eval/src/compare.ts` was deleted with the promptfoo eval on 2026-12-14 (#8172), and mteb keeps its source `recipes/compare-runs/compare.ts`. The eval now compares with `capricious compare`.
