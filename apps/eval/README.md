# eval

The search eval of agent-backlog. It answers #7515: can `list --search` and
`list --similar` become one command, with one default, that is not worse than
today's command on each job a search serves?

Each test has a job in `metadata.job`:

- `duplicate`: an item whose description names the item it duplicates; the
  query is the item's title and description, and the item itself is left out
  of each answer (`vars.exclude`).
- `lookup`: a `list --search` or `list --similar` that an agent ran in the last
  14 days of Claude Code transcripts, and the item it then showed, updated or
  closed.
- `listing`: a query that an agent gave `list --search`, and every item that
  today's `list --search` finds for it.

Three providers in `src/providers/` read the live search index,
`~/.agent-backlog/search.sqlite`, read-only, with the retrievers of the CLI:

- `search`: today's `list --search`, every item that holds every word, best
  BM25 first.
- `similar`: today's `list --similar`, the ten items most like the query by
  meaning and by words, without its fallback to words alone.
- `all-words-fused`: the merge candidate, the items of `search` ranked by the
  search of `similar` (`src/providers/fused-order.ts`).

## Run

```sh
npx nx run eval:build-tests   # writes data/tests.json
npx nx run eval:eval          # duplicate and lookup tests, all three providers
npx nx run eval:eval:listing  # listing tests, search and all-words-fused
```

`build-tests` reads the backlog, the search index and the transcripts of the
last 14 days. A `listing` test holds the items that the index finds when
`build-tests` runs, so run it again before `eval:listing` when the backlog has
changed since.

`eval` gives each provider's ranked list for each test, as a list of item
ids best first, which `@zukhruf/evals/ranking` reads in its order, and scores it under
MTEB's names (`src/scorers.ts`): `ndcg_at_10`, `mrr_at_10`, `recall_at_1`,
`recall_at_5` and `recall_at_10`. `eval:listing` passes a test when the answer lists exactly
the expected items, in any order.

`similar` and `all-words-fused` embed each query with Qwen3-Embedding-0.6B on
the llama.cpp server of `AGENT_BACKLOG_EMBEDDING_URL`, or the Mac mini's
router, `http://mac-mini.tailf1764a.ts.net:9931/v1`, when it is unset. Each
vector is kept in `data/query-vectors.sqlite`, so a rerun embeds no query
again.

Extra arguments go to `promptfoo eval`, such as
`npx nx run eval:eval -- --filter-metadata job=lookup --filter-first-n 10`.

## Compare

```sh
npx nx run eval:compare -- out/eval.json search all-words-fused --job lookup
```

`compare` reads a promptfoo output file of `eval` (relative to `src/`, or `-`
for stdin) and compares a change provider to a baseline provider, test by test
(`vars.queryId`), with the paired bootstrap of `@zukhruf/evals`: 10,000 seeded
resamples, a 95% percentile interval, `ndcg_at_10` as the primary score and
Holm over the others. It prints the page of `@zukhruf/evals/report` as
Markdown: the verdicts, recall at 1, 5 and 10, and the `ndcg_at_10` of each
test. Its arguments are
`<out.json> <baseline> <change> [--job <duplicate|lookup>] [--origin <search|similar>] [page.html]`:
`--job` and `--origin` keep the tests of that job or lookup origin, and a
`page.html` path also writes the page as HTML.

## Output

- `data/tests.json`: the tests.
- `data/query-vectors.sqlite`: the query vectors.
- `src/out/eval.json` and `src/out/listing.json`: the results of the last run.
  promptfoo keeps every run in its own store too: `npx promptfoo view`.

`data/` and `src/out/` are git-ignored.
