# eval/search

The eval of agent-backlog's search (#7515). It compares search methods, its systems, on searches that agents really ran, over one corpus: every backlog item of every repo. The three collections that it searches are:

- `lookup-search`: the keyword searches (`agent-backlog items list -q`). The baseline is `search`, the command the agent used.
- `lookup-similar`: the searches by meaning (`items list --similar`). The baseline is `similar`, the method and the embedding model that the command has today.
- `duplicate`, **duplicate question retrieval** (BEIR's CQADupStack and Quora): before an agent files an item, it searches for one that is already filed. The query is the title of an item that was closed as a duplicate, and the relevant item is the other item of its pair. The dataset takes the pair from the link that `agent-backlog items complete --duplicate-of` recorded (the store's table `completed_into`), and from the note in the item's description, such as "duplicate of #682", only for a done item with no such record.

## Data

[`apps/eval/dataset-builder`](../dataset-builder/README.md) builds the three datasets that this eval reads, and this project shares no code with it. `src/collections/agent-backlog.ts` names them and the Hub they come from, and `src/hf-download.ts` reads them with `hf download`:

| Dataset                                    | Collections                                         | Answers                                                     |
| ------------------------------------------ | --------------------------------------------------- | ----------------------------------------------------------- |
| `ezzabuzaid/agent-backlog-search`          | `lookup-search`, `lookup-similar`                   | none: a judge grades what the systems find                  |
| `ezzabuzaid/agent-backlog-duplicates`      | `duplicate`                                         | the pairs, and a judge grades the rest (#9550)              |
| `ezzabuzaid/agent-backlog-duplicate-judge` | `duplicate-judge-built`, `duplicate-judge-recorded` | known by how a pair is made or recorded; they check a judge |

Until the first release, all three come from the local hub of the dataset builder, at `main`. Start it and upload the drafts with `npx nx run eval-dataset-builder:stage`. A stage is keyed by the content of the files, so a new draft makes every result stale, and the same draft in a new hub makes none stale. When the hub is down, `hf` reads the last `main` it downloaded, with no error. No sign-in is needed, and the hub never gets the `HF_TOKEN` of the shell.

Each collection has the splits `dev` and `test`, except `duplicate-judge-recorded`, which has only `dev` (see [Checks](#checks)). The dataset puts all searches of one session on one side.

## Commands

Run them from the repo root:

```sh
npx capricious list --root apps/eval/search --env-file .env
npx capricious plan --root apps/eval/search --env-file .env
npx capricious repro 'run:lookup-search@dev/any-word' --root apps/eval/search --env-file .env --workers 4
```

- **Systems by words need nothing else.** They ask no model, and the first one over a new draft builds its index in a few seconds.
- **`similar*`, `meaning*`, `merged` and `any-word-windows-meaning-reranked` cost money and send private text out.** `perplexity/pplx-embed-v1-0.6b` on OpenRouter (`OPENROUTER_API_KEY`) embeds the items and the queries, $0.004 per million tokens, at a host with zero data retention. Without the key they fail at once. Each vector is kept in the cache, so a text is paid for once. `agent-backlog items list --similar` uses the same model at the same host, through a model object of its own (#10306).
- **`similar-reranked` and `similar-reranked-backlog` cost money and send private text out.** They send each query and its top 100 items to `cohere/rerank-5-fast` on OpenRouter (`OPENROUTER_API_KEY`), $0.02 per million tokens, at Cohere with zero data retention. Without the key they fail at once. `duplicate-hosted-rerank` holds them apart, and a `capricious repro` with no stage name runs them too. The first score of each query and document is kept in the cache, so a re-run reads it and pays nothing. Scores drift between identical calls on `rerank-3-lite` (#8124); on `cohere/rerank-5-fast` nobody has measured it.
- **`judge` and `judge-check` spend the usage limits of the plan of this machine's own Claude login.** Each needs Ezz's go. `src/judges/claude-code-batch.ts` runs a batch on this machine: one `claude -p` process, on that login (see below) and with no API key, loads the mod `judge-mod/`, which asks the model once for each request. Its cost column shows Anthropic's batch list price, though nobody is charged. By the API's own token count, Claude Code adds nothing in front of a prompt: a request through the mod counts one input token fewer than the same request in a plain API call, and the same 23 judge-check pairs got the same grades on both routes but for one pair (2026-12-24). Claude Code sends its own cap of 6,144 output tokens where the judge declares 4,096 (#10172). A rate limit, an overload and an outage are waited out, so a batch can stay pending for hours. An error that a person must clear, such as a sign-out, fails the batch at once. The reason of a failed batch is in the `failed` list of the judgments file and in the batch's folder: `stop.json` for an error that stopped it, `last-error.json` for requests that ran out of tries, and `host.log` for a host that crashed.

That process talks to Anthropic itself, not through claude-pool (`src/judges/own-login.ts`). It does not start when Claude Code's record of the login says that paid extra usage is on, or does not say. The record is `oauthAccount.hasExtraUsageEnabled` in `~/.claude.json`, or in `$CLAUDE_CONFIG_DIR/.claude.json`. The process also does not start when Claude Code can use another record than the one read: when `CLAUDE_CONFIG_DIR` or `HOME` is a relative path, or when `env` in the user's `settings.json` names one of them. The check promises only what Claude Code last recorded, not what the account is set to now: after a change of the setting at claude.ai the record can be out of date. A send that was refused leaves nothing behind: run the same command again after the correction.

`src/judges/claude-plan.ts` replaces that batch when the judge files switch to it (#10141); no judge file uses it yet. Its host, `src/judges/claude-code-host.ts`, uses the same login with the same check.

### Stop a judge batch

A batch is a folder of `output/judge-jobs/`, git-ignored, with the private text of its requests. Ctrl-C on `capricious judge` does not stop the process that answers them, the host: it goes on spending the plan's limits, and the next `capricious judge` finds its answers. To stop it, press Ctrl-C first, because a running `capricious judge` starts a new host in its place. Then stop the host, whose process id is on the last line of the folder's `hosts.jsonl`:

```sh
kill "$(tail -n 1 apps/eval/search/output/judge-jobs/<batch id>/hosts.jsonl | jq .pid)"
```

The next `capricious judge` goes on with the batch and asks only the requests with no answer. Once `capricious judge` has printed that a batch ended and has written its judgments, nothing reads the batch's folder any more and you may delete it.

The stages write under `output/`, each split in a folder of its own. While the eval reads drafts, no file under `output/` is in git:

- `output/runs/`: a new draft replaces every run file, and one over `lookup-search` has 22 MB.
- `output/judgments/` and `output/judge-checks/` hold the judge's paid grades. They quote the ticket text of a draft, which has not passed the secret check, and this repo is public. They are published with the dataset's upload.
- `output/agreements/`, `output/scores/` and `output/verdicts/` are made again by `capricious repro`, `capricious score` and `capricious compare`. The agreements come from the judge-check files, with no new grade.
- `output/checks/` holds the answer of each check, made again by `capricious repro` from the judge-check files, with no new grade.
- `output/judge-jobs/` and `output/cache/` hold private text or what is made of it.
- `output/.journal/` has a `.gitignore` of its own. While a judge's batch runs, it holds the batch's record and the paid answers that no judgments file has yet: do not delete it.

`output/cache/` has two folders:

- `output/cache/paid/` holds `model-cache.sqlite`, each vector and each reranker score that a model gave: move it, never delete it.
- `output/cache/elt/` holds the search indexes, 500 to 850 MB for each dataset of a draft. A run builds them again from the dataset and the paid folder.

### The paid cache

A run opens `output/cache/paid/model-cache.sqlite` and never makes it. When the file is not there, each system fails with an error that names the path.

- A machine that has a `model-cache.sqlite` moves it there, with its `-wal` file if there is one, while no run is open.
- A machine that never had one makes an empty file, once, from the repo root. The runs fill it as they ask the models for vectors and scores:

  ```sh
  mkdir -p apps/eval/search/output/cache/paid
  touch apps/eval/search/output/cache/paid/model-cache.sqlite
  ```

### Old indexes

`npx nx run eval-search:prune-indexes` removes the indexes of each draft that no collection of `src/collections/` reads any more, and `npx nx run eval-search:prune-indexes --dry-run --output-style=static` only lists them. Run it after `npx nx run eval-dataset-builder:stage`. It keeps the indexes that a run reads at that moment, and it never reads the paid folder.

## Measures

Runs read 100 deep and the measures cut at 10, as TREC and BEIR run deep and score at k. `src/measures.ts` names each measure as ir_measures does, and a comparison that names another does not compile.

- The lookups: a judge grades each item from 0 to 3, and 2 or more is relevant, TREC DL's level for UMBRELA's grades. So the names hold the level: `RR(rel=2)@10`, `Success(rel=2)@5`. nDCG@10 weighs each grade.
- The duplicates: a pair is the same work or it is not, so `RR@10` and `Success@5` need no level.

## Checks

Each file of `src/checks/` holds one judge against pairs whose answer is known. `same-work-sonnet` and `same-work-opus` ask Sonnet 5.6 and Opus 5.6 the same question, whether two tickets as they were filed are duplicates, and each must pass alone. No evaluation uses either judge yet.

- `duplicate-judge-built` on `dev` has the pass marks: at most 2 of its 28 zeros graded 1, and at most 2 of its 34 ones graded 0. The marks are a proposal, and they go to Ezz before any `capricious judge-check`. When a new draft changes those counts, `judge-check` refuses the check before it sends a pair, `repro` fails on it, and `plan` does not show it.
- `duplicate-judge-recorded` on `dev` is reported with no mark: it is small, and it grows with each recorded closing.

No check reads `test`. `duplicate-confirm` holds out the recorded pairs of `test` until Ezz allows them, so `duplicate-judge-recorded` lists only `dev`, and capricious refuses a check of its `test`.

## Decisions

Each file of `src/decisions/` holds a collection's `test` out (capricious ADR 0007): no evaluation runs, judges or scores it, and a comparison of it is refused. The systems are compared and a change is picked on `dev` only. No decision sets a change yet, and each rule is a placeholder: a change and its real rule go to Ezz before any `capricious confirm`, which runs the two systems on `test` once and commits its record for good.

## Systems

Each file of `src/systems/` is one system, and its comment says what it ranks, except two files of k1 and b grids: `src/systems/bm25-grid.ts`, the grids of #8567 with 19 points each over `any-word` and `search`, and `src/systems/any-word-windows-bm25-grid.ts`, which holds two points over `any-word-windows`. The families below each change `any-word-windows` (BM25 over FTS5 `unicode61`, any word, windows of 1,024 of the embedder's tokens, 128 shared, each item ranked by its best window), and `lookup-search`, `lookup-similar` and `duplicate` each run all of them:

- `title-weight-1`, `-2`, `-3`, `-5` and `-10`: FTS5's column weights, `weights: [w, 1]` of the match's hits (`@zukhruf/retrieval` ADR 0035), over a table of two columns, the item's title and the window's text, with `TitleWeightMatch` of `src/search/title-weight-match.ts`, OrMatch's query with the weights (a copy, `docs/copied-code.md` C10). Each window's body drops the title that elt's first window of an item starts with, so title and body are two clean fields (BM25F, as Elasticsearch's `combined_fields` sees them) and `title-weight-1` is the neutral control for the move from one column to two. `src/indexing/fielded-index.ts` builds that table in a file of the eval's own beside the windowed index, named after it with `.fielded`: elt owns the windowed index and may build it again, so the file is a `VACUUM INTO` copy of it plus the table, whose rowid is the passage's, and it is built again when the sha256 of the windowed index's passages (their ordered id and text) or the build rule changes.
- `phrase-boost`: `PhraseBoostMatch` of `src/search/phrase-boost-match.ts`, OrMatch's query plus, for two or more words, the words as one phrase and as `NEAR(…, 10)`; the retriever's BM25 sums over each phrase of the query, every one scored, so a window that holds the words in order or close together gains score, and a one-word query runs as OrMatch.
- `common-terms-0.01` and `-0.05`: `CommonTermsMatch` of `@zukhruf/retrieval/sqlite`, whose words in more than that share of the items only add to the score of the items that rarer words find; a query of only common words runs as their AND.
- `mix-title-phrase`: `phrase-boost`'s query over the two columns of `title-weight-2`.
- `any-word-windows-k1-1.2-b-0.3` and `-b-0.5`: a lower b, so a long window loses less score. The default b, 0.75, is `any-word-windows` itself.
- `every-word-first-windows` and `-weight-2`: the top 100 of `search-windows`, whose windows hold every word, and the top 100 of `any-word-windows`, fused by reciprocal rank. `-weight-2` weighs a place in `search-windows` 2 times.
- `any-word-windows-tokenizers`: the top 100 of each of `any-word-windows`, `any-word-windows-porter` and `any-word-windows-trigram`, fused by reciprocal rank.
- `any-word-windows-sum`: each item ranked by the sum of the scores of its windows that hold a word, not by its best window.

The families below search by meaning, with the vectors of `src/indexing/embedding-model.ts`, and `lookup-search`, `lookup-similar` and `duplicate` each run all of them:

- `meaning` and `meaning-windows`: the search by meaning alone, over whole items and over the windows, the control that BEIR and MTEB report beside each fusion.
- `similar-window-100-windows-min-max` and `-distribution-based`: `similar-window-100-windows` fused by the scores of the two lists, not by their ranks.
- `similar-window-100-windows-meaning-weight-0.5` and `-2`: `similar-window-100-windows` with a place in the list by meaning weighed half of, or 2 times, one in the list by words.
- `meaning-title-phrase`: the top 100 of `meaning-windows` and the top 100 of `mix-title-phrase`, fused by reciprocal rank.
- `any-word-windows-meaning-reranked`: the top 100 of `any-word-windows`, reranked by the cosine similarity of the query and the window that ranked each item.

No result over the new datasets is recorded yet. The results over the old one, which had 96 keyword searches on `dev` with the opened item as the answer, are in git before 2026-12-24.

## Workers

Run a system with `--workers 4`. Each worker thread builds its own system, and the workers share one load of the index file (`docs/copied-from-memory-curator.md`). On 2026-12-24, on devbox with 32 processors, 4 workers answered fastest in every family and 8 were slower than 4 (#8141, over the old dataset).

## Why duplicate queries are titles

An item's description holds its close notes, written after it was filed, that name or describe the item it duplicates ("duplicate of #682", "same as"). The title is what a person filing the duplicate would search with, as BEIR's CQADupStack asks with a duplicate's title.
