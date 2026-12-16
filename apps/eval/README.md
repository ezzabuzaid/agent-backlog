# eval

The eval of agent-backlog's search (#7515). agent-backlog's two list commands serve two tasks over one corpus, every backlog item of every repo, each scored on its own: duplicate is one test collection, and lookup is two, one for each command the agent ran, each with a dev and a test split. #8214 added a fresh real split to each and two synthetic collections for its one confirmation (see Data and Decisions):

- `lookup`, **known-item search** (TREC's known-item tasks): an agent knows the item exists and wants that one. The query is what an agent gave `agent-backlog list --search` or `--similar` in a Claude Code transcript, and the item it then acted on (`show`, `update`, `done`, `reopen`, `remove`, `wait`, `ask` or `decide <id>`) is relevant only when that search's printed list showed it, as a click log counts only a click on a shown result. So a label is an item that today's `--search` or `--similar` printed, and the command the agent used has an advantage as the baseline; the judge's graded pools of #8281 step B check that advantage on `lookup-search@dev` (Systems, Graded pools), but do not remove it. The queries split by the flag they ran with, the subsets `search` and `similar`, each compared with the command the agent used as its baseline. Each flag's queries split again into a dev half and a test half, as PyTerrier tunes on train topics and reports on test topics: the collections `lookup-search` and `lookup-similar` each declare the splits `dev`, `test` and `fresh`. Each origin's query ids are sorted by the sha256 of the id, and the first half (rounded up) is dev, the rest test: 295 and 295 for search, 57 and 56 for similar, of which commit `2af7205` keeps the shown ones, 96 and 91, 25 and 22. The split depends on neither a query's text nor any score. The comparisons run on dev, where the grid's winner is picked; test confirms that one system once and picks nothing (see Decisions).
- `duplicate`, **duplicate question retrieval** (BEIR's CQADupStack and Quora): before an agent files an item, it searches for one that is already filed. `add` checks nothing itself, so agents run the same list commands. The query is the title of an item whose description names the item it duplicates, and the duplicated item is relevant.

## Data

The data is the private Hugging Face dataset `ezzabuzaid/agent-backlog-search` at the commit that `src/collections/agent-backlog.ts` pins, read through the Hub's cache with `HfFileSystem` of `@zukhruf/fs`. It is one dataset repo: a `README.md` whose configs name the files of each subset, as MTEB's retrieval datasets do; the subsets `search` and `similar`, each with the splits `dev`, `test` and `fresh`, `duplicate` with the splits `test` and `fresh`, and `similar-synthetic` and `duplicate-synthetic` with the split `test`; one shared `corpus.jsonl`; the lookups' queries in `queries.jsonl` and the duplicate titles in `duplicate/queries.jsonl`; and the qrels in `qrels/<subset>/<split>.jsonl`. `src/collections/agent-backlog.ts` exports its file system and grade scale, and each of the five collections of `src/collections/` reads one subset and declares its splits (capricious ADR 0006), each read with `new HfDatasetLayout({ subset, split })` of `@zukhruf/evals/ranking` (the lookups' with `queries: lookupQuery`, see Item signals): `lookup-search` and `lookup-similar` the splits `dev`, `test` and `fresh`, `duplicate` the splits `test` and `fresh`, and `similar-synthetic` and `duplicate-synthetic` the split `test`. Each collection has one evaluation of the same name, and each comparison names the split it compares. A new snapshot changes only that file's `revision`. A document's text is the item's description and source, one per line, as agent-backlog's search index holds them after the title.

Every command reads `HF_TOKEN`, a token of the dataset, from the repo's `.env`. Run them from the repo root:

```sh
npx capricious plan --root apps/eval --env-file .env
npx capricious plan --check --root apps/eval --env-file .env
npx capricious run lookup-search --root apps/eval --env-file .env
```

`list` takes no `--env-file` (capricious 0.1.4), so give the file to Node:

```sh
node --env-file=.env node_modules/.bin/capricious list --root apps/eval
```

To build the dataset again:

```sh
node --env-file=.env apps/eval/src/build/build-collections.ts
```

It reads `~/.agent-backlog/backlog.sqlite` and the Claude Code transcripts of the last 14 days, so each build is a new snapshot. It writes a fresh folder in the system's temporary folder, never in the repo: a card that names `duplicate/queries.jsonl` first, then one `HfDatasetLayout.write` for each subset and split, the lookups' halves by the sha256 rule above and duplicate into `test`. Then it uploads every file to the dataset, creating it private when it does not exist, and prints the new commit. Since `fa8776b` the lookup collections refuse a query row without `at` and `session`, which this build (and `fresh-collections.ts`) does not write: set the revision that `src/build/lookup-context.ts` reads to that commit, run `node --env-file=.env apps/eval/src/build/lookup-context.ts upload` (see below), and pin the commit it prints in `src/collections/agent-backlog.ts`.

Commit `930a600` adds the split `fresh` to each subset, `search`, `similar` and `duplicate`: queries that no system was tuned or compared on (#8214). `node --env-file=.env apps/eval/src/build/fresh-collections.ts` builds the pairs again from the backlog and the transcripts of the last 60 days, keeps a pair only when neither its query id nor its query text is in commit `4960126` (a lookup id hashes the query and its answer, so a seen text with a new answer is not fresh) and its answer is in that commit's corpus, and prints the counts it kept and dropped: 837 search, 25 similar and 6 duplicate pairs. The fresh queries go to new files, `fresh-queries.jsonl` and `duplicate/fresh-queries.jsonl`, and the qrels to `qrels/<subset>/fresh.jsonl`. The card names each queries file under the splits that read it, since a config of several splits is read by the split's name. Only those files and the card are uploaded, so every other file keeps the bytes of `4960126`.

Commit `15b33b3` adds the subsets `similar-synthetic` and `duplicate-synthetic`, split `test`: 300 synthetic queries each, for the jobs whose real queries are too few (#8214). `node --env-file=.env apps/eval/src/build/synthetic-collections.ts [estimate | write | upload]` has `qwen/qwen4-35b-a3b`, the model the pilot picked, write for an item of the corpus the text an agent passes to `--similar` to find it, or the title an agent files for the same work again, with `src/build/synthetic-queries.ts`: only OpenRouter endpoints of Zero Data Retention serve a call (`provider.zdr`), and each answer is kept in `output/cache/model-cache.sqlite`, so a re-run pays nothing. The targets are the corpus items in the pilot's seeded order, in the status mix of each job's real answers, after the pilot's 40 and without the items of the 8 few-shot examples. A query is kept only when the share of its words that the item holds is at most the real queries' 90th percentile, and the walk goes on down the order until 300 are kept (467 calls for similar, 305 for duplicate). A query `synthetic-<job>-<item>` is graded 1 for the item it was written from. The script prints a bound of the cost from the live ZDR prices and sends nothing above $10. The queries go to `<subset>/queries.jsonl` and the qrels to `qrels/<subset>/test.jsonl`; only those files and the card are uploaded, so every file of `930a600` but the card keeps its bytes.

Commit `2af7205` keeps in each lookup qrels file only the pairs whose search showed the item (#8281). `node --env-file=.env apps/eval/src/build/shown-lookups.ts [upload]` reads `qrels/search/<split>.jsonl` and `qrels/similar/<split>.jsonl` of `dev`, `test` and `fresh` at `15b33b3`, builds the pairs again from the backlog and the transcripts of the last 60 days and keeps a pair only when the search's output prints the picked id where a list prints a result, with no digit after it: `#<id>` at the start of a line after optional `│`, spaces or tabs (the text output); `"id":<id>` with any whitespace between, anywhere (`--json`, indented or compacted by `jq -c`); `id=<id>` or `id: <id>` at the start of a line after optional spaces or tabs; or the id at the start of a line after optional spaces or tabs, followed by a space, tab, `,`, `:` or the line's end (an agent's jq or awk reformat, such as `.[].id` or `@csv`). A pick in the search's own command line gives no pair: the agent chose it before it saw the list. Only the preview that Claude Code keeps of a long output counts, as the agent saw only that. It keeps each row whose query id is among them, to the byte and in its order: search keeps 96 of 295 dev, 91 of 295 test and 294 of 837 fresh rows, similar 25 of 57, 22 of 56 and 9 of 25 (not shown 168, 169, 450 and 28, 31, 14; picked in the search's own command line 25, 27, 90 and 3, 1, 2). A row whose query no transcript of those days rebuilds (its transcript is gone or unreadable) is unverified and dropped, counted apart. Each split is filtered in place, not built again, since the dev/test boundary is a position in a sorted list. Only those 6 files are uploaded, so every other file keeps the bytes of `15b33b3`.

Commit `fa8776b` gives each judged lookup the time and session of its search, for the item-signal screen (#8281). `node --env-file=.env apps/eval/src/build/lookup-context.ts [upload]` reads `queries.jsonl` and `fresh-queries.jsonl` at `2af7205`, keeps only the 537 rows that a lookup qrels file names (234 and 303; the other 1,028 are the picks the shown filter dropped), adds `at` (the time of the agent step that ran the search, the first entry of its message, so it errs early) and `session` (the main session's id, as `item_events` records it) to each, and keeps every other byte. It also writes `item-history.jsonl`: one row per corpus item, with `_id`, `created_at_ms` and `events` [{ `session`, `at_ms` }] from the backlog's `item_events`, which start on 2026-11-26 (236 of the 537 lookups ran after that). Only those 3 files change; every other file keeps the bytes of `2af7205`. An item's past repository and open or done state are not written: rebuilding them from transcripts leaked (#8484 logs them in the CLI).

The stages write their outputs under `output/` (`capricious.config.ts`), each split in a folder of its own: `runs/<collection>/<split>/`, `scores/<evaluation>/<split>/`. The run files of `output/runs/` are committed, as ids and scores, and so are a decision's records, `output/decisions/<decision>/<split>.json`; `.prettierignore` leaves `output/` out, as the bin writes its JSON in its own style and a record keeps the bytes it was written with. `output/cache/` holds the search indexes, the vectors, the reranker's scores and the synthetic queries' generations, all private text or of it, and stays out of git.

Every evaluation scores the six measures of `src/measures.ts`, each named as ir_measures names it (`@zukhruf/evals`' `Measure`, capricious 0.1.25): RR@10, Success@1, Success@5, Success@10, nDCG@10 and R@100. Runs read 100 deep and the measures cut at 10, as TREC and BEIR run deep and score at k, and R@100 shows what a reranker could still find. A comparison or a decision names a measure by that name: `MRR@10` or `S@5` does not compile.

`similar-reranked` and `similar-reranked-backlog` send each query and its top 100 items to `mongodb/rerank-3-lite` on OpenRouter, with `provider.data_collection: "deny"`, so only a host that keeps from training on prompts gets the text. That is not zero data retention, and #8231 moves them to a ZDR reranker. They read `OPENROUTER_API_KEY` from the same `.env`, as `src/build/synthetic-queries.ts` does, whose every call asks OpenRouter for zero data retention (`provider.zdr: true`):

```sh
npx capricious compare duplicate-rerank --root apps/eval --env-file .env
```

The service's scores drift between identical calls (#8124), so the first score of each query and item is kept in `output/cache/model-cache.sqlite` beside the vectors, and a re-run reads it: it calls OpenRouter for no pair it has scored and writes the same run files.

## Decisions

Each file of `src/decisions/` holds a collection's later splits out (capricious ADR 0007): no evaluation runs, judges or scores them, and a comparison or `capricious qrels --split` of one is refused. The systems are compared and a change is picked on the selection split only:

| decision                 | evaluation       | selection | held out        | baseline  |
| ------------------------ | ---------------- | --------- | --------------- | --------- |
| `lookup-search-confirm`  | `lookup-search`  | `dev`     | `test`, `fresh` | `search`  |
| `lookup-similar-confirm` | `lookup-similar` | `dev`     | `test`, `fresh` | `similar` |
| `duplicate-confirm`      | `duplicate`      | `test`    | `fresh`         | `similar` |

`duplicate` has no dev split (#8233), so it picks on `test`. The synthetic collections have one split and hold nothing out. No decision sets a change yet, so no system runs on a held-out split, and `plan` shows each held-out split's confirm stage blocked with the leader on the selection split. Each rule is a placeholder in the form of `@zukhruf/evals`' `DecisionRule` (evals ADR 0020): no success measure, and a guardrail of Success@5 with an absolute margin of 0.03 for search and 0.05 for similar, and of RR@10 with 0.05 for duplicate. #8281's family 4 named `mix-phrase-touched` as the candidate change for `lookup-search` only (Systems, The combined screen); a change and its real rule go to Ezz before any `capricious confirm`, which runs the two systems on each held-out split once and commits its record for good, with the measures by the names they give themselves (zukhruf #8366, capricious 0.1.25).

The held-out splits are not unseen. Before decisions existed, `test` was compared on (`lookup-search-test-confirm`, `any-word-windows` against `search`; `lookup-similar-test-confirm`, `similar-windows-porter` against `similar`; and the test halves that motivated #8214), and so was `fresh` (#8214's `confirm-8214-*` comparisons, `any-word-windows` against `search` and `similar`, on the lookups and the duplicates, decided by hand in `src/build/gate-8214.ts`); those files are in git history, deleted with #8398. So a later confirmation on these splits says that they were used, or holds out a newer fresh split instead. The run files of the held-out splits, `output/runs/<collection>/test/` and `fresh/` of `lookup-search`, `lookup-similar` and (`fresh` only) `duplicate`, are #8214's runs, kept as history at the paths of capricious 0.1.24: no stage reads them while their split is held out.

## Systems

Each file of `src/systems/` is one system, and its comment says what it ranks, except `src/systems/bm25-grid.ts`, which holds the k1 and b grids of #8567: 19 points each over `any-word` and `search`, the points of k1 {0.6, 0.9, 1.2, 1.5, 2} by b {0.3, 0.5, 0.75, 0.9} without the default 1.2/0.75, which is the system itself. #8281's screen 1 adds three families that re-order like `any-word-windows` (BM25 over FTS5 `unicode61`, any word, windows of 1,024 of the embedder's tokens, 128 shared, each item ranked by its best window), free, local and of no model:

- `title-weight-1`, `-2`, `-3`, `-5` and `-10`: FTS5's column weights, `weights: [w, 1]` of the match's hits (`@zukhruf/retrieval` ADR 0035), over a table of two columns, the item's title and the window's text, with `TitleWeightMatch` of `src/search/title-weight-match.ts`, OrMatch's query with the weights (a copy, `docs/copied-code.md` C10). Each window's body drops the title that elt's first window of an item starts with, so title and body are two clean fields (BM25F, as Elasticsearch's `combined_fields` sees them) and `title-weight-1` is the neutral control for the move from one column to two. `src/indexing/fielded-index.ts` builds that table in a file of the eval's own beside the windowed index, named after it with `.fielded`: elt owns the windowed index and may build it again, so the file is a `VACUUM INTO` copy of it plus the table, whose rowid is the passage's, and it is built again when the sha256 of the windowed index's passages (their ordered id and text) or the build rule changes.
- `phrase-boost`: `PhraseBoostMatch` of `src/search/phrase-boost-match.ts`, OrMatch's query plus, for two or more words, the words as one phrase and as `NEAR(…, 10)`; the retriever's BM25 sums over each phrase of the query, every one scored, so a window that holds the words in order or close together gains score, and a one-word query runs as OrMatch.
- `common-terms-0.01` and `-0.05`: `CommonTermsMatch` of `@zukhruf/retrieval/sqlite`, whose words in more than that share of the items only add to the score of the items that rarer words find; a query of only common words runs as their AND.

The rule, written before the run: a family passes the screen when its best variant on `lookup-search@dev` has a Success@5 above `any-word-windows`' and a 95% interval of the difference whose lower end is above -0.03 (`lookup-search-dev-fields`, `lookup-search-dev-phrase`). A family that passes goes to the combined screen, then to one confirmation on held-out data nobody has seen (Decisions). The labels are items that `--search` printed, one column and every word, so their bias works against these systems.

### Item signals (#8281 screen 2)

A lookup query is a record, `LookupQuery` of `src/search/lookup-query.ts`: its text as the `query` of a `QueryBundle`, the time `at` of the search and its Claude Code `session` (capricious ADR 0005). `at` is the time of the step, the first entry of its assistant message, so every call of one message shares it: an item event that an earlier call of the same message wrote can fall after `at`, so a signal can miss it, but no event that ran after the search falls before it. The lookup collections read each row of `queries.jsonl` with that `QueryFormat`, and a row without the context is refused, so the lookup queries files hold only the judged lookups. Every earlier system answers by the text alone through `byText`, which hands it the topics and each query as text, so its run does not change, and the judge's `{query}` is the same text.

The signal systems take `any-word-windows`' top 100, divide each text score by the query's top score, so the top is 1, add the weight times one signal of the item, and sort again, as Elasticsearch's `rank_feature` adds to a query's score (`SignalRerank` of `src/search/signal-rerank.ts`). A `tiebreak` variant orders by the signal only the items of equal text score, as Algolia's custom ranking does. Items of equal score keep `any-word-windows`' order, so a signal of 0 gives its run. One family per signal:

- `touched-tiebreak`, `-0.5`, `-1`, `-2`: 1 when the lookup's session wrote the item before the lookup.
- `recency-7d`, `-30d`, `-90d`: a gauss decay of the item's age at the lookup's time, `exp(-(age / scale)² · ln 2)`, 0.5 at the scale, weight 1; 0 for an item created at or after it.

The item's repository and its open or done status at the lookup's time are not screened: rebuilding them at a past time from the transcripts leaks what happened after it. #8484 logs clean events for a later screen.

The leakage rule: a signal reads only what was true before the lookup's time T. Today's state leaks (#8281: Success@5 64.6 → 44.8 on dev). `ItemHistory` of `src/search/item-history.ts` reads the dataset's `item-history.jsonl`, whose rows hold each item's creation time and the session and time of each of its `item_events`, oldest first, and answers each question as of T; an event or a creation at T counts as after. `touched` reads only the events before T, and `recency` only the creation time.

The known leak: the corpus holds each item's title and description as they are today, so an edit after T shows in the text a lookup at T matches.

The rule, written before the run: the same as screen 1, per family (`lookup-search-dev-touched`, `-recency`): the best variant's Success@5 on `lookup-search@dev` is above `any-word-windows`', and the lower end of the 95% interval of the difference is above -0.03. The slice of the lookups after 2026-11-26, when `item_events` start, is reported apart: before it no item is touched.

### The combined screen (#8281 family 4)

The screens' winners, `title-weight-2`, `phrase-boost` and `touched-0.5`, are combined, each pair and all three, from the same parts:

- `mix-title-phrase`: `phrase-boost`'s query, `phraseBoost` of `src/search/phrase-boost-match.ts`, as the `expression` of `TitleWeightMatch`, with the weights `[2, 1]` over the fielded index of `title-weight-2`. FTS5 matches a phrase or a NEAR group only inside one column, so a phrase whose words fall in the title and in the body gets no boost here, while `phrase-boost`'s one-column windows give it one.
- `mix-title-touched`: `SignalRerank` with `touched` at a weight of 0.5 over `title-weight-2`'s top 100.
- `mix-phrase-touched`: the same over `phrase-boost`'s top 100.
- `mix-all`: the same over `mix-title-phrase`'s top 100.

The rule, written before the run: the same as the screens (`lookup-search-dev-mix`): the best mix's Success@5 on `lookup-search@dev` is above `any-word-windows`', and the lower end of the 95% interval of the difference is above -0.03. A mix that passes goes to one confirmation on held-out data, whose change and rule go to Ezz first.

The result, 96 dev lookups: the screen passes. `mix-phrase-touched` and `mix-all` tie for the best Success@5, +0.0521 over `any-word-windows`, 95% interval [-0.0104, 0.1146] and [-0.0104, 0.1250]; `mix-title-phrase` and `mix-title-touched` gain +0.0417. Against the best single winner, from the score files and as a description only (no test):

| system               | Success@5 | RR@10  |
| -------------------- | --------- | ------ |
| `any-word-windows`   | 0.6458    | 0.4096 |
| `title-weight-2`     | 0.6771    | 0.4137 |
| `phrase-boost`       | 0.6667    | 0.4473 |
| `touched-0.5`        | 0.6875    | 0.4457 |
| `mix-title-phrase`   | 0.6875    | 0.4461 |
| `mix-title-touched`  | 0.6875    | 0.4363 |
| `mix-phrase-touched` | 0.6979    | 0.4653 |
| `mix-all`            | 0.6979    | 0.4536 |

The best single winner by Success@5, `touched-0.5`, is matched by `mix-title-phrase` and `mix-title-touched` and passed by one lookup (+0.0104) by `mix-phrase-touched` and `mix-all`; by RR@10, `mix-phrase-touched` is above every single winner (+0.0180 over `phrase-boost`), and adding the title weight to it (`mix-all`) lowers RR@10.

### Graded pools (#8281 step B)

The shown-pick labels count only the item the agent picked, from the output of the command it ran, so a system that puts a different but useful item first gets no credit. The judge `umbrela-haiku` (the UMBRELA prompt, `claude-haiku-5-5` at low effort through Anthropic's batch API, fixed sampling as the model takes no temperature, each grade with its rationale) graded the 2,859 pairs of the `lookup-search@dev` pool that had no label (each system's top 10) from 0 to 3 on 2026-12-16, for $0.51: 553 at 0, 1,638 at 1, 658 at 2 and 10 at 3, none failed. capricious makes a pair relevant at grade 2 or more, UMBRELA's cut, and keeps each shown pick relevant: 764 of the 2,955 pairs, a median of 7 per lookup, where the shown picks give 1. `capricious judge-check` ($0.02) graded the 83 shown picks of the pool with the same request: the judge grades 67.5% of them 2 or more and 97.6% 1 or more, and it ranks the 44 systems as the shown picks do with a Kendall tau of 0.78 on Success@5 and 0.60 on RR@10 (`output/agreements/lookup-search/dev/umbrela-haiku.json`). The grading of 2026-12-15 (bb25bc9), under the provider's default sampling and without rationales, graded only 39.8% of the shown picks 2 or more and is replaced; capricious 0.1.29 refuses its file. `lookup-similar@dev` is graded the same way: 780 pairs for $0.16 (140 at 0, 469 at 1, 151 at 2, 20 at 3), and the judge grades 95% of its 20 shown picks 2 or more, with a tau of 0.92 on Success@5.

| system               | Success@5 | RR@10  | nDCG@10 |
| -------------------- | --------- | ------ | ------- |
| `any-word-windows`   | 0.9688    | 0.8305 | 0.6446  |
| `title-weight-2`     | 0.9688    | 0.8242 | 0.6505  |
| `phrase-boost`       | 0.9792    | 0.8340 | 0.6499  |
| `touched-0.5`        | 0.9688    | 0.8039 | 0.6384  |
| `mix-title-phrase`   | 0.9688    | 0.8320 | 0.6549  |
| `mix-title-touched`  | 0.9688    | 0.7941 | 0.6429  |
| `mix-phrase-touched` | 0.9792    | 0.8074 | 0.6400  |
| `mix-all`            | 0.9688    | 0.7984 | 0.6428  |

The screens' rule on the graded pools: fields fails (`title-weight-2`, Success@5 +0.0000 [-0.0313, 0.0313]), touched fails (`touched-0.5`, +0.0000), phrase passes (`phrase-boost`, +0.0104 [0.0000, 0.0313]), recency fails (`recency-7d`, -0.1250), and the combined screen passes with `mix-phrase-touched` (+0.0104 [0.0000, 0.0313]), the candidate of the shown-pick screen. `any-word-windows` already has a relevant item in its top 5 for 96.9% of the lookups, so each difference is one lookup. By RR@10, `phrase-boost` gains +0.0035 and `mix-phrase-touched` loses 0.023.

A lookup is known-item search (Data), so the shown-pick verdicts stay the screen; the graded pools are the check of their bias. The two views now name the same candidate, `mix-phrase-touched`, by one lookup on each. The confirmation's candidate is picked again on both views when the confirmation starts.

## Why duplicate queries are titles

An item's description holds its close notes, written after it was filed, that name or describe the item it duplicates ("merged into #4515", "folded into", "subsumed by", "replaced by", "covered by"). The title is what a person filing the duplicate would search with, as BEIR's CQADupStack asks with a duplicate's title.
