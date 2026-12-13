# Copied code

Each entry is a piece of knowledge that two places hold as copies. Mirror each fix to the parts that an entry calls the same, in every copy, and name every copy's file in the commit message.

agent-backlog moved here from agent-plugin's `tools/agent-backlog` on 2026-12-04. google-tasks stayed in agent-plugin (`tools/google-tasks`), so C4, C5 and M4 have one copy in each repo: a fix lands in both repos, and agent-plugin's `docs/copied-code.md` holds the same entries. M3's two copies are both in this repo.

## C4: the keywords-only warning of a search

Source: `packages/search/src/keywords-only-warning.ts`. Copy: agent-plugin `tools/google-tasks/src/search/keywords-only-warning.ts`.

The same parts: `KeywordsOnlyWarning`. The different parts: its `code` (`AGENT_BACKLOG_SIMILAR_BY_WORDS_ONLY` here), and since fc3b589 (#7495) its comment's no-vector clause: here 'no item has a vector yet', in google-tasks 'some tasks have no vector yet', because google-tasks still answers by words while any task lacks a vector (agent-plugin #7596 brings it to agent-backlog's rule). Backlog #5704 holds the trigger, a third consumer.

The OpenRouter embedding model and its key reader left agent-backlog when `--similar` moved to a llama.cpp server, so agent-plugin `tools/google-tasks/src/search/openrouter-embedding-model.ts` has no copy here any more.

The Linux read rule of a secret: the credential name is `<service>.<account>` (the Keychain's pair). 1) If `CREDENTIALS_DIRECTORY` is set and `<dir>/<name>` exists, its content is the value. 2) Else read `~/.config/credstore.encrypted/<name>` (missing means not set) and pipe its bytes on stdin to `systemd-creds --user decrypt --name=<name> - -`; its stdout is the value. Never a secret in argv; every other error propagates. Three copies hold this rule, all in agent-plugin: `tools/google-tasks` `openRouterApiKey`, `hooks/shell-guard/agent-shell.zsh` (the Nx cache credentials) and `tools/claude-pool` `token-file.ts`. The shared secret package that would hold it once is #6350, deferred by Ezz. Until then mirror every fix of the rule in all three copies and name each copy's file in the commit message.

## C5: the query side of a Qwen3 search

`packages/search/src/search-retrievers.ts`, agent-plugin `tools/google-tasks/src/search/task-search.ts` and, since retrieval-eval 8395a51, retrieval-eval's `apps/agent-backlog/src/systems/` (since retrieval-eval 368170d every system file that searches by meaning holds its own copy of the wiring and of `QUERY_INSTRUCTION`; `grep -l QUERY_INSTRUCTION apps/agent-backlog/src/systems/*.ts` lists them).

The same parts: `WrappableModel` as the type of the search's `model` option, and a `wrapEmbeddingModel` over it whose `transformParams` puts `QUERY_INSTRUCTION` before each query. The different part: the task in `QUERY_INSTRUCTION`. The third place makes strike 3: #5733's trigger, a third search, is met; Ezz chose not to extract now (2026-12-10), so every fix is mirrored in the CLI's file, google-tasks' task-search.ts and each retrieval-eval system file that `grep -l QUERY_INSTRUCTION apps/agent-backlog/src/systems/*.ts` lists, until #5733 starts.

## C6: every match of a keyword search

`packages/search/src/backlog-search.ts` `keywords()`, `apps/eval/src/build-tests.ts` `listingTests()` and `apps/eval/src/providers/backlog-search.ts` (the eval's providers), and since retrieval-eval 8395a51 its `apps/agent-backlog/src/systems/merged.ts` with `src/indexing/collection-index.ts` `passageCount` (since retrieval-eval 52a7106, which indexes with elt as the CLI does) (a copy for the agent-backlog eval root, #7843), and since 2026-12-13 `apps/sqlite-bench/src/commands.ts` (the capture's `list --search`).

The same parts: count the rows of the vectorizer's passages table and pass that count as `topK` to `everyWord.retrieve`, since one passage is one item and a keyword search lists every match. The different part: agent-backlog's eval opens the index without a pass and ignores the CLI's repository filter; retrieval-eval's copy runs one elt pass over its snapshot first and has no repository filter. Three places is strike 3, but the fix belongs in `@zukhruf/retrieval` (zukhruf #5597: no way to ask a keyword retriever for every match), so #7527 waits on #5597 and every place switches when it ships; the two `apps/eval` places go with `apps/eval`. sqlite-bench's copy also applies the CLI's repository filter (C7) and opens the index without a pass.

## C7: the filter of a backlog search

`packages/search/src/backlog-search.ts` `filterOf` (the source) and `apps/sqlite-bench/src/commands.ts` `filterOf` (the copy, 2026-12-13, the sqlite-bench pilot).

The same parts: the `BacklogFilters` of a search become the `Filter` on the metadata that each passage carries. The different part: none. The copy exists because `filterOf` is private and the search has no keyword read without its pass (#8103); when #8103 ships, the copy goes.

## C8: the agent-backlog subcommands of a Bash line

`apps/eval/src/lookups.ts` `simpleCommands` and `parsed` (the source) and `apps/sqlite-bench/src/weights.ts` (the copy, 2026-12-13).

The same parts: split a Bash tool call into its simple commands with `shell-quote` and keep the ones that run `agent-backlog`. The different part: the eval keeps the `list --search` and `list --similar` queries; the bench counts each subcommand. A third consumer extracts them (#8104); until then a fix goes into both, and the commit names both files.

## C9: when a published or clean check is stale

`packages/readiness/src/condition-evaluator.ts` `isStale` (the source: 10 minutes for npm, 1 minute for git) and `apps/sqlite-bench/src/sample.ts` (the copy, in SQL, 2026-12-13).

The same parts: the two windows. The copy picks only items whose checks are current at the capture's frozen clock, so the capture runs no `npm view` or `git status`. It goes when the evaluator takes its checkers from its caller (#8102).

## M3: run the agent-backlog CLI in a child with its own HOME

Both copies are in this package: `apps/cli/src/cli/add.test.ts` (`agentBacklog` and `gitRepository`, with `spawnSync`) and `apps/cli/src/cli/readiness.test.ts` (the same two helpers with `execFile`, `--json` on each command, and a fake npm registry as `npm_config_registry`). Backlog #4210 tracks the move to `apps/cli/src/testing/` when a third test file needs them.

## M4: the stand-in for the embedding model

`packages/search/src/backlog-search.test.ts` and agent-plugin `tools/google-tasks/src/search/task-search.test.ts`: `conceptModel` and `conceptOf`. The concepts are each test's own data. The different part: the `provider` and `modelId` of the stand-in (`llama.cpp.embedding` and `Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0` here, the OpenRouter model in the copy).

M5, the OpenRouter embeddings endpoint and the routing tests of the model, is no longer in this ledger: its copy here was deleted with the OpenRouter model, and google-tasks keeps its file.

## M6: choosing the backlog backend from AGENT_BACKLOG_URL

Source: `apps/cli/src/program.ts` (`openBacklog`). Copy: `apps/explorer/src/server/backlog-api.ts`, made 2026-12-04 for #7246 step 3.

The same parts: `AGENT_BACKLOG_URL` set (from the project's own startup env schema) gives `RemoteBacklog(url)` from `@agent-backlog/backlog-remote`; unset gives the local SQLite store (`BacklogRepository` over `getBacklogDirectory()`), with no fallback between them. The different part: the CLI also builds `LocalSearch` for the local path, while the explorer needs no search. Interim rule: mirror every fix in both copies and name both files in the commit. Backlog #7257 holds the trigger, a third consumer.

## M7: the tool calls of a Claude Code transcript with their results

`apps/eval/src/build-tests.ts` (`bashTranscripts`, `answeredBashCommands`) and agent-plugin `skills/housekeeping/scripts/lib/session.mjs` (`toolCalls`), made 2026-12-07 in f28552e.

The same parts: walk a `@deepagents/trajectory` trajectory's main steps and each subagent trajectory's steps, and join every `step.tool_calls` entry to the `step.observation.results` entry whose `source_call_id` is its `tool_call_id`, keeping only calls that have a result. The different part: the eval keeps Bash command strings in order; housekeeping keeps every tool with its input, cwd, times and result detail. On 2026-12-10 the eval's copy moved to retrieval-eval `apps/agent-backlog/src/build/` (459d6e2; since eb8b871 the walk is in `agent-searches.ts`), with the rest of the test builder: Ezz chose to move it, and `apps/eval` is deleted when Ezz says: the root gave its verdicts on 2026-12-10, and on 2026-12-11 he held the deletion until the setup is simpler. Until then `build-tests.ts` keeps the old copy, which is a move in progress, not a third consumer. Interim rule: mirror every fix in both copies and name both files in the commit. Backlog #7532 holds the trigger: a third consumer, or deepagents #7526 shipping a reader that both switch to.

## M9: compare two providers of one promptfoo retrieval eval with the paired bootstrap

Source: mteb `recipes/compare-runs/compare.ts`. Copy: `apps/eval/src/compare.ts`, made 2026-12-07 for #7515 step 2d.

The same parts: read a promptfoo output file, split its rows by `provider.label` into one `RunLog` per provider (`PromptfooSamples` with the test of `vars.queryId` and `QrelsVarsCase`), pair two of them in a `RunPair`, and print a `Page` of `Verdicts` (primary `ndcg_at_10`, with `recall_at_10` and `mrr_at_10`), recall `Cutoffs` and `TestScores` of `ndcg_at_10`, from a seeded 95% percentile interval (`Linear`). The different parts: the copy keeps only the tests whose `metadata.job` and `metadata.origin` match `--job` and `--origin` (`node:util` `parseArgs`), reads `-` as stdin, draws 10,000 resamples from `@zukhruf/random`'s `defaultRng(2026)` where the source draws 2,000 from `pure-rand`, and shows recall at 1, 5 and 10 where the source shows 1, 3, 5, 10 and 20. Interim rule: mirror every fix in both copies and name both files in the commit. The trigger is a third place that reads promptfoo output into a `RunPair`.

Diverged 2026-12-13 (#8126): the copy moved to `@zukhruf/evals` 0.8.499, whose `PairedBootstrap` is gone: verdicts come from `ManyToOneVerdicts({ primary, secondaries, comparison: new PairedComparison(resampling) })`, `Verdicts` takes `{ verdicts }`, `PromptfooSamples` takes `call: new PromptfooCall()`, and each provider's `RunLog` id is `${evalId}/${label}`, as `ManyToOneVerdicts` refuses two experiments with one id. The source in mteb is still on `@zukhruf/evals` ^0.8.274; its move to the same API is filed in mteb, and the two copies match again when it lands.

Two near compositions are not copies of this knowledge. offers-evals `apps/offers/src/report/page.ts` reads `promptfoo export` files with `PromptfooSamples`, but one run per file, labelled by model and commit, so its pair is two evals, not two providers of one eval. agent-plugin `skills/memory-curator/eval/score.ts` builds its `Sample`s by hand from its own run files and reads no promptfoo output. What all four share is the resampling composition (a seeded `randomIndex`, `nResamples` and a 2.5%–97.5% `PercentileInterval` with `Linear`), each with its own generator (`pure-rand`, `python-random`, `@zukhruf/random`): that is knowledge of `@zukhruf/evals`, not of this entry.
