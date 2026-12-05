# Copied code

Each entry is a piece of knowledge that two places hold as copies. Mirror each fix to the parts that an entry calls the same, in every copy, and name every copy's file in the commit message.

agent-backlog moved here from agent-plugin's `tools/agent-backlog` on 2026-12-04. google-tasks stayed in agent-plugin (`tools/google-tasks`), so C4, C5, M4 and M5 have one copy in each repo: a fix lands in both repos, and agent-plugin's `docs/copied-code.md` holds the same entries. M3's two copies are both in this repo.

## C4: the OpenRouter embedding model and the keywords-only warning of a search

Source: `packages/search/src/openrouter-embedding-model.ts` and `packages/search/src/keywords-only-warning.ts`. Copy: agent-plugin `tools/google-tasks/src/search/openrouter-embedding-model.ts` and agent-plugin `tools/google-tasks/src/search/keywords-only-warning.ts`.

The same parts: `openRouterApiKey` (`OPENROUTER_API_KEY`, else the macOS Keychain item of service `openrouter` and account `agent-backlog`), `openRouterEmbeddingModel` (Qwen3-Embedding-8B on DeepInfra alone at 1024 dimensions, requests of at most 72,000 characters, a refused request halved), and `KeywordsOnlyWarning`. The different parts: the import of `EMBEDDING_DIMENSIONS`, the command that `OpenRouterKeyMissingError` names (`--similar` here, `similar` in the copy), and the `code` of the warning (`AGENT_BACKLOG_SIMILAR_BY_WORDS_ONLY` here). Backlog #5704 holds the trigger, a third consumer.

## C5: the query side of a Qwen3 search

`packages/search/src/backlog-search.ts` and agent-plugin `tools/google-tasks/src/search/task-search.ts`.

The same parts: `WrappableModel` as the type of the search's `model` option, and a `wrapEmbeddingModel` over it whose `transformParams` puts `QUERY_INSTRUCTION` before each query. The different part: the task in `QUERY_INSTRUCTION`. Backlog #5733 holds the trigger, a third search.

## M3: run the agent-backlog CLI in a child with its own HOME

Both copies are in this package: `apps/cli/src/cli/add.test.ts` (`agentBacklog` and `gitRepository`, with `spawnSync`) and `apps/cli/src/cli/readiness.test.ts` (the same two helpers with `execFile`, `--json` on each command, and a fake npm registry as `npm_config_registry`). Backlog #4210 tracks the move to `apps/cli/src/testing/` when a third test file needs them.

## M4: the stand-in for Qwen3-Embedding on OpenRouter

`packages/search/src/backlog-search.test.ts` and agent-plugin `tools/google-tasks/src/search/task-search.test.ts`: `conceptModel` and `conceptOf`. The concepts are each test's own data. This entry moves with C4.

## M5: the OpenRouter embeddings endpoint and the routing tests of the model

`packages/search/src/openrouter-embedding-model.test.ts` and agent-plugin `tools/google-tasks/src/search/openrouter-embedding-model.test.ts`: `openRouterEmbeddings()`, `boundedEmbeddings(limit)` and `indexWaitingForVectors`, through `Msw` of `@zukhruf/testing/msw`. These tests need `@zukhruf/testing` with #6881, because the test runner of `@zukhruf/nx` runs them at the same time. The test of a task or item longer than every provider reads the `<name>_embeddings` and `<name>_passage_texts` tables of the vectorizer, the names since elt 0.13.32 (before: `<name>_chunk_vectors` and `<name>_chunk_texts`).

## M6: choosing the backlog backend from AGENT_BACKLOG_URL

Source: `apps/cli/src/cli.ts` (`openBacklog`). Copy: `apps/explorer/src/server/backlog-api.ts`, made 2026-12-04 for #7246 step 3.

The same parts: `AGENT_BACKLOG_URL` set (from the project's own startup env schema) gives `RemoteBacklog(url)` from `@agent-backlog/backlog-remote`; unset gives the local SQLite store (`BacklogRepository` over `getBacklogDirectory()`), with no fallback between them. The different part: the CLI also builds `LocalSearch` for the local path, while the explorer needs no search. Interim rule: mirror every fix in both copies and name both files in the commit. Backlog #7257 holds the trigger, a third consumer.
