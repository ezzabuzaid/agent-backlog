# eval

The eval of agent-backlog's search (#7515). agent-backlog's two list commands serve two tasks over one corpus, every backlog item of every repo, each scored on its own: duplicate is one test collection, and lookup is four, a dev and a test half for each command the agent ran. #8214 adds five more for its one confirmation (a fresh real split of each subset and two synthetic subsets; see Data, the `confirm-8214-*` comparisons and `src/build/gate-8214.ts`):

- `lookup`, **known-item search** (TREC's known-item tasks): an agent knows the item exists and wants that one. The query is what an agent gave `agent-backlog list --search` or `--similar` in a Claude Code transcript, and the item it then acted on (`show`, `update`, `done`, `reopen`, `remove`, `wait`, `ask` or `decide <id>`) is relevant only when that search's printed list showed it, as a click log counts only a click on a shown result. So a label is an item that today's `--search` or `--similar` printed, and the command the agent used has an advantage as the baseline; the paid judge of #8281 step B removes it. The queries split by the flag they ran with, the subsets `search` and `similar`, each compared with the command the agent used as its baseline. Each flag's queries split again into a dev half and a test half, as PyTerrier tunes on train topics and reports on test topics: `lookup-search-dev`, `lookup-search-test`, `lookup-similar-dev` and `lookup-similar-test`. Each origin's query ids are sorted by the sha256 of the id, and the first half (rounded up) is dev, the rest test: 295 and 295 for search, 57 and 56 for similar, of which commit `2af7205` keeps the shown ones, 96 and 91, 25 and 22. The split depends on neither a query's text nor any score. The comparisons run on dev, where the grid's winner is picked; test confirms that one system once and picks nothing.
- `duplicate`, **duplicate question retrieval** (BEIR's CQADupStack and Quora): before an agent files an item, it searches for one that is already filed. `add` checks nothing itself, so agents run the same list commands. The query is the title of an item whose description names the item it duplicates, and the duplicated item is relevant.

## Data

The data is the private Hugging Face dataset `ezzabuzaid/agent-backlog-search` at the commit that `src/collections/agent-backlog.ts` pins, read through the Hub's cache with `HfFileSystem` of `@zukhruf/fs`. It is one dataset repo: a `README.md` whose configs name the files of each subset, as MTEB's retrieval datasets do; the subsets `search` and `similar`, each with the splits `dev`, `test` and `fresh`, `duplicate` with the splits `test` and `fresh`, and `similar-synthetic` and `duplicate-synthetic` with the split `test`; one shared `corpus.jsonl`; the lookups' queries in `queries.jsonl` and the duplicate titles in `duplicate/queries.jsonl`; and the qrels in `qrels/<subset>/<split>.jsonl`. `src/collections/agent-backlog.ts` exports its file system and grade scale, and each of the ten collections of `src/collections/` reads one subset and split with `new HfDatasetLayout({ subset, split })` of `@zukhruf/evals/ranking`. A new snapshot changes only that file's `revision`. A document's text is the item's description and source, one per line, as agent-backlog's search index holds them after the title.

Every command reads `HF_TOKEN`, a token of the dataset, from the repo's `.env`. Run them from the repo root:

```sh
npx capricious plan --root apps/eval --env-file .env
npx capricious run lookup-search-dev --root apps/eval --env-file .env
```

`list` takes no `--env-file` (capricious 0.1.4), so give the file to Node:

```sh
node --env-file=.env node_modules/.bin/capricious list --root apps/eval
```

To build the dataset again:

```sh
node --env-file=.env apps/eval/src/build/build-collections.ts
```

It reads `~/.agent-backlog/backlog.sqlite` and the Claude Code transcripts of the last 14 days, so each build is a new snapshot. It writes a fresh folder in the system's temporary folder, never in the repo: a card that names `duplicate/queries.jsonl` first, then one `HfDatasetLayout.write` for each subset and split, the lookups' halves by the sha256 rule above and duplicate into `test`. Then it uploads every file to the dataset, creating it private when it does not exist, and prints the new commit to pin in `src/collections/agent-backlog.ts`.

Commit `930a600` adds the split `fresh` to each subset, `search`, `similar` and `duplicate`: queries that no system was tuned or compared on (#8214). `node --env-file=.env apps/eval/src/build/fresh-collections.ts` builds the pairs again from the backlog and the transcripts of the last 60 days, keeps a pair only when neither its query id nor its query text is in commit `4960126` (a lookup id hashes the query and its answer, so a seen text with a new answer is not fresh) and its answer is in that commit's corpus, and prints the counts it kept and dropped: 837 search, 25 similar and 6 duplicate pairs. The fresh queries go to new files, `fresh-queries.jsonl` and `duplicate/fresh-queries.jsonl`, and the qrels to `qrels/<subset>/fresh.jsonl`. The card names each queries file under the splits that read it, since a config of several splits is read by the split's name. Only those files and the card are uploaded, so every other file keeps the bytes of `4960126`.

Commit `15b33b3` adds the subsets `similar-synthetic` and `duplicate-synthetic`, split `test`: 300 synthetic queries each, for the jobs whose real queries are too few (#8214). `node --env-file=.env apps/eval/src/build/synthetic-collections.ts [estimate | write | upload]` has `qwen/qwen4-35b-a3b`, the model the pilot picked, write for an item of the corpus the text an agent passes to `--similar` to find it, or the title an agent files for the same work again, with `src/build/synthetic-queries.ts`: only OpenRouter endpoints of Zero Data Retention serve a call (`provider.zdr`), and each answer is kept in `output/cache/model-cache.sqlite`, so a re-run pays nothing. The targets are the corpus items in the pilot's seeded order, in the status mix of each job's real answers, after the pilot's 40 and without the items of the 8 few-shot examples. A query is kept only when the share of its words that the item holds is at most the real queries' 90th percentile, and the walk goes on down the order until 300 are kept (467 calls for similar, 305 for duplicate). A query `synthetic-<job>-<item>` is graded 1 for the item it was written from. The script prints a bound of the cost from the live ZDR prices and sends nothing above $10. The queries go to `<subset>/queries.jsonl` and the qrels to `qrels/<subset>/test.jsonl`; only those files and the card are uploaded, so every file of `930a600` but the card keeps its bytes.

Commit `2af7205` keeps in each lookup qrels file only the pairs whose search showed the item (#8281). `node --env-file=.env apps/eval/src/build/shown-lookups.ts [upload]` reads `qrels/search/<split>.jsonl` and `qrels/similar/<split>.jsonl` of `dev`, `test` and `fresh` at `15b33b3`, builds the pairs again from the backlog and the transcripts of the last 60 days and keeps a pair only when the search's output prints the picked id where a list prints a result, with no digit after it: `#<id>` at the start of a line after optional `│`, spaces or tabs (the text output); `"id":<id>` with any whitespace between, anywhere (`--json`, indented or compacted by `jq -c`); `id=<id>` or `id: <id>` at the start of a line after optional spaces or tabs; or the id at the start of a line after optional spaces or tabs, followed by a space, tab, `,`, `:` or the line's end (an agent's jq or awk reformat, such as `.[].id` or `@csv`). A pick in the search's own command line gives no pair: the agent chose it before it saw the list. Only the preview that Claude Code keeps of a long output counts, as the agent saw only that. It keeps each row whose query id is among them, to the byte and in its order: search keeps 96 of 295 dev, 91 of 295 test and 294 of 837 fresh rows, similar 25 of 57, 22 of 56 and 9 of 25 (not shown 168, 169, 450 and 28, 31, 14; picked in the search's own command line 25, 27, 90 and 3, 1, 2). A row whose query no transcript of those days rebuilds (its transcript is gone or unreadable) is unverified and dropped, counted apart. Each split is filtered in place, not built again, since the dev/test boundary is a position in a sorted list. Only those 6 files are uploaded, so every other file keeps the bytes of `15b33b3`.

The stages write their outputs under `output/` (`capricious.config.ts`). The run files of `output/runs/` are committed, as ids and scores. `output/cache/` holds the search indexes, the vectors, the reranker's scores and the synthetic queries' generations, all private text or of it, and stays out of git.

`similar-reranked` and `similar-reranked-backlog` send each query and its top 100 items to `mongodb/rerank-3-lite` on OpenRouter, with `provider.data_collection: "deny"`, so only a host that keeps from training on prompts gets the text. That is not zero data retention, and #8231 moves them to a ZDR reranker. They read `OPENROUTER_API_KEY` from the same `.env`, as `src/build/synthetic-queries.ts` does, whose every call asks OpenRouter for zero data retention (`provider.zdr: true`):

```sh
npx capricious compare duplicate-rerank --root apps/eval --env-file .env
```

The service's scores drift between identical calls (#8124), so the first score of each query and item is kept in `output/cache/model-cache.sqlite` beside the vectors, and a re-run reads it: it calls OpenRouter for no pair it has scored and writes the same run files.

## Why duplicate queries are titles

An item's description holds its close notes, written after it was filed, that name or describe the item it duplicates ("merged into #4515", "folded into", "subsumed by", "replaced by", "covered by"). The title is what a person filing the duplicate would search with, as BEIR's CQADupStack asks with a duplicate's title.
