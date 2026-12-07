# Copied code

Each entry is a piece of knowledge that two places hold as copies. Mirror each fix to the parts that an entry calls the same, in every copy, and name every copy's file in the commit message.

agent-backlog moved here from agent-plugin's `tools/agent-backlog` on 2026-12-04. google-tasks stayed in agent-plugin (`tools/google-tasks`), so C4, C5 and M4 have one copy in each repo: a fix lands in both repos, and agent-plugin's `docs/copied-code.md` holds the same entries. M3's two copies are both in this repo.

## C4: the keywords-only warning of a search

Source: `packages/search/src/keywords-only-warning.ts`. Copy: agent-plugin `tools/google-tasks/src/search/keywords-only-warning.ts`.

The same parts: `KeywordsOnlyWarning`. The different part: its `code` (`AGENT_BACKLOG_SIMILAR_BY_WORDS_ONLY` here). Backlog #5704 holds the trigger, a third consumer.

The OpenRouter embedding model and its key reader left agent-backlog when `--similar` moved to a llama.cpp server, so agent-plugin `tools/google-tasks/src/search/openrouter-embedding-model.ts` has no copy here any more.

The Linux read rule of a secret: the credential name is `<service>.<account>` (the Keychain's pair). 1) If `CREDENTIALS_DIRECTORY` is set and `<dir>/<name>` exists, its content is the value. 2) Else read `~/.config/credstore.encrypted/<name>` (missing means not set) and pipe its bytes on stdin to `systemd-creds --user decrypt --name=<name> - -`; its stdout is the value. Never a secret in argv; every other error propagates. Three copies hold this rule, all in agent-plugin: `tools/google-tasks` `openRouterApiKey`, `hooks/shell-guard/agent-shell.zsh` (the Nx cache credentials) and `tools/claude-pool` `token-file.ts`. The shared secret package that would hold it once is #6350, deferred by Ezz. Until then mirror every fix of the rule in all three copies and name each copy's file in the commit message.

## C5: the query side of a Qwen3 search

`packages/search/src/search-retrievers.ts` and agent-plugin `tools/google-tasks/src/search/task-search.ts`.

The same parts: `WrappableModel` as the type of the search's `model` option, and a `wrapEmbeddingModel` over it whose `transformParams` puts `QUERY_INSTRUCTION` before each query. The different part: the task in `QUERY_INSTRUCTION`. Backlog #5733 holds the trigger, a third search.

## C6: every match of a keyword search

`packages/search/src/backlog-search.ts` `keywords()`, `apps/eval/src/build-tests.ts` `listingTests()` and `apps/eval/src/providers/backlog-search.ts` (the eval's providers).

The same parts: count the rows of the vectorizer's passages table and pass that count as `topK` to `everyWord.retrieve`, since one passage is one item and a keyword search lists every match. The different part: the eval opens the index without a pass and ignores the CLI's repository filter. Three places is strike 3, but the fix belongs in `@zukhruf/retrieval` (zukhruf #5597: no way to ask a keyword retriever for every match), so #7527 waits on #5597 and all three switch when it ships.

## M3: run the agent-backlog CLI in a child with its own HOME

Both copies are in this package: `apps/cli/src/cli/add.test.ts` (`agentBacklog` and `gitRepository`, with `spawnSync`) and `apps/cli/src/cli/readiness.test.ts` (the same two helpers with `execFile`, `--json` on each command, and a fake npm registry as `npm_config_registry`). Backlog #4210 tracks the move to `apps/cli/src/testing/` when a third test file needs them.

## M4: the stand-in for the embedding model

`packages/search/src/backlog-search.test.ts` and agent-plugin `tools/google-tasks/src/search/task-search.test.ts`: `conceptModel` and `conceptOf`. The concepts are each test's own data. The different part: the `provider` and `modelId` of the stand-in (`llama.cpp.embedding` and `Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0` here, the OpenRouter model in the copy).

M5, the OpenRouter embeddings endpoint and the routing tests of the model, is no longer in this ledger: its copy here was deleted with the OpenRouter model, and google-tasks keeps its file.

## M6: choosing the backlog backend from AGENT_BACKLOG_URL

Source: `apps/cli/src/cli.ts` (`openBacklog`). Copy: `apps/explorer/src/server/backlog-api.ts`, made 2026-12-04 for #7246 step 3.

The same parts: `AGENT_BACKLOG_URL` set (from the project's own startup env schema) gives `RemoteBacklog(url)` from `@agent-backlog/backlog-remote`; unset gives the local SQLite store (`BacklogRepository` over `getBacklogDirectory()`), with no fallback between them. The different part: the CLI also builds `LocalSearch` for the local path, while the explorer needs no search. Interim rule: mirror every fix in both copies and name both files in the commit. Backlog #7257 holds the trigger, a third consumer.

## M7: the tool calls of a Claude Code transcript with their results

`apps/eval/src/build-tests.ts` (`bashTranscripts`, `answeredBashCommands`) and agent-plugin `skills/housekeeping/scripts/lib/session.mjs` (`toolCalls`), made 2026-12-07 in f28552e.

The same parts: walk a `@deepagents/trajectory` trajectory's main steps and each subagent trajectory's steps, and join every `step.tool_calls` entry to the `step.observation.results` entry whose `source_call_id` is its `tool_call_id`, keeping only calls that have a result. The different part: the eval keeps Bash command strings in order; housekeeping keeps every tool with its input, cwd, times and result detail. Interim rule: mirror every fix in both copies and name both files in the commit. Backlog #7532 holds the trigger: a third consumer, or deepagents #7526 shipping a reader that both switch to.
