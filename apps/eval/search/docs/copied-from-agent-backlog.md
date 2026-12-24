# Code copied from the CLI's search

The system `search` ranks the snapshot as agent-backlog's CLI ranks its live index; `similar` and `merged` use the method of the CLI's `items list --similar` with the same embedding model at the same host, and no query instruction, as the CLI (#9458). The other systems use the same parts on purpose and are no copy. 24 systems form a grid, `<method>[-windows][-<tokenizer>]`: the method is `search` (every word), `any-word`, `similar` (fusion window 10) or `similar-window-100`; the chunking is the whole item, or `-windows` of 1,024 of the embedder's tokens with 128 shared, each item ranked by its best window (MaxP); the FTS5 tokenizer is `unicode61`, `-porter` (`porter unicode61`) or `-trigram`. `similar-reranked` adds a rerank stage on top of `similar-window-100`'s fusion, and `similar-reranked-backlog` is `similar-reranked` with a reranker told the backlog task. This app keeps its own copy of `@agent-backlog/search`'s wiring, because each copy below differs from the CLI's on purpose, for the reason written under it. Both are built from the same published parts: elt's `@eltjs/elt`, `@eltjs/elt-sqlite` and `@eltjs/vectorizer`, `@zukhruf/retrieval` and `@zukhruf/model-middleware` at the versions that each `package.json` pins (neither calls `@zukhruf/vectors`, since both search by meaning in memory). Both embed with `perplexity/pplx-embed-v1-0.6b` on OpenRouter at the host `perplexity`, through two model objects until #10306: this app's `indexing/embedding-model.ts` has a model id that does not name the host and sends at most 16 texts a request, where the CLI's `packages/search/src/embedding-model.ts` names the host in its id and sends at most 32,000 bytes. Only the wiring and its settings are copied.

The reason is the Rule of Three. The CLI's `packages/search` is the first place; this app is the second. When a third place needs the wiring, it moves into a package that each place depends on. Until then, a fix in one copy is made in the other copy too, and the commit names both files. #7843 holds the trigger, a third consumer.

The live index holds the vectors of another model, and about 790 of its long items are still embedded whole (#7855); this copy embeds today's cut, as the CLI's code asks.

The code moved here from retrieval-eval's `apps/agent-backlog` (#8172), where it was a copy of this repo at `1403a16`. Paths on the left are in this repo; `apps/eval/src/…` on the left is the promptfoo eval that this app replaced, in git history before #8172. Paths on the right are in `apps/eval/search/src`, except the test builder's, which were in `apps/eval/dataset/src` (#8778) until they were deleted on 2026-12-22.

## Copied with changes

**`apps/eval/src/providers/fused-order.ts` → `search/fused-order.ts`.**
The ids are strings, not numbers. Why: `systems/merged.ts` orders passage ids, `<document id>:0`, not item ids.

**`packages/search/src/search-retrievers.ts` → each file of `systems/`.**
The CLI's `searchRetrievers` wiring is spelled out in each system file, which builds only the retrievers it ranks with, in plain sight (Ezz, 2026-12-11): the same `SqlitePassageStore`, `SqliteKeywordIndex`, `AndMatch` or `OrMatch` BM25 retriever, `SqliteEmbeddingRetriever({ model, search: new MemoryExactSearch(new SqlitePassageVectors({ store, table })) })`, where it searches by meaning, and `FusionRetriever` with the keys `meaning` and `words`. A fix to the CLI's `search-retrievers.ts` is mirrored in each system file that holds the part it changes.

**`apps/eval/search/src/startup.ts` → `startup.ts`.**
A schema of the environment, checked with `env.parse` as capricious's [`packages/cli/src/startup.ts`](https://github.com/ezzabuzaid/capricious/blob/main/packages/cli/src/startup.ts) checks its own, with no `ProcessEnv` declaration. It reads `OPENROUTER_API_KEY`, for the systems that search by meaning, as the CLI does for `--similar`, and exports the parsed `settings`.

**`packages/search/src/backlog-search.ts` (`searchIndex`) → `search/search-index.ts`.**

- `searchIndex` takes the path of the index file, not the folder of `search.sqlite`.
- The Vectorizer loads the columns `title` and `text`, not `title`, `description` and `source`: the collection's text holds the description and the source, so a passage's text is the same lines.
- It declares no `metadata` (repository, kind, work type, status), and a system adds no filter of its own, as `items list --all` does with no other filter. On `duplicate`, whose queries are items of the corpus, the runner gives each `retrieve` call the filter `source != <query id>`, which leaves out the query's own item, and the systems pass it on.
- The name, the key, `chunking: 'none'`, the `Intl.Segmenter` cut to `EMBEDDED_CHARACTERS` (3,500) graphemes, the dimensions and the clock are the same. `EMBEDDED_CHARACTERS` is imported from `@agent-backlog/search`, not copied.
- `searchIndex` takes the `chunking` of elt's Vectorizer, the eval's own addition: windows are counted by the embedder's own tokenizer (`@huggingface/tokenizers`, its `tokenizer.json` at a pinned commit through `hf download`, `src/hf-download.ts`), and only a whole item is cut to `EMBEDDED_CHARACTERS`.
- `searchIndex` takes a `tokenize` option that the CLI's config does not have, the eval's own addition: with it, the Vectorizer's keyword index gets `keywords: { tokenize }`, FTS5's tokenize argument; with none, it gets no `keywords` and keeps SQLite's `unicode61`, as the CLI's index does.

Why: the documents of a test collection have the columns of BEIR's corpus, not of the backlog's items.

**`BacklogSearch`'s pipeline in `packages/search/src/backlog-search.ts` → `indexing/collection-index.ts`.**

- An `IterableSource` gives the corpus of the collection's `Topics` (its corpus and queries, as capricious 0.1.11 hands them to a system) as one snapshot stream, `full_refresh` and `overwrite_dedup`, not the backlog's changes since a version, `incremental` and `append_dedup`.
- Each snapshot of a collection, chunking and tokenizer of its keyword index has its own file, `output/cache/elt/<snapshot>.<item or w<maxTokens>o<overlapTokens>>.<tokenize>.sqlite` (`unicode61` when the system names none), as Pyserini names an index `<corpus>.<representation>`, not `~/.agent-backlog/search.sqlite`. `npx nx run eval-search:prune-indexes` removes the files of a snapshot that no collection reads.
- Every vector, of a document and of a query, goes through the `ModelCacheStore` of `@zukhruf/model-middleware` over a `SqliteDatabase` of `@zukhruf/database` in `output/cache/paid/model-cache.sqlite`, which a run opens and never makes, as the promptfoo eval's `apps/eval/src/providers/backlog-search.ts` kept its query vectors. A second collection of the same documents, and a second run, call the model for no text.
- One `Pipeline.run()`, then the run fails unless the vectorizer's status view says `current` with no pending or failed row. `indexCollection`, for a search by words, gives the pipeline a model that sends nothing, under the name of the one that embeds, and counts only the rows of the passages. `indexVectors`, for a search by meaning, needs `OPENROUTER_API_KEY` and counts the vectors too. Callers that index one file at once share that run in a `SingleFlight`, and a caller by meaning that joined a run by words asks for a run again, so it never reads an index that lacks a vector ([copied-from-memory-curator.md](./copied-from-memory-curator.md)), where the CLI takes a `Mutex`, because a search there must see every write before it. There is no warning or fallback to words when the model does not answer: a snapshot does not change while a run reads it, and a failed embedding fails the run of a search by meaning.

Why: a run indexes a fixed snapshot, and each system reads the index on the run's scope.

**`apps/eval/src/providers/search.ts`, `similar.ts` and `all-words-fused.ts` → `systems/search.ts`, `systems/similar.ts` and `systems/merged.ts`.**

- Each is a System of `@capricious/cli`, not a promptfoo provider: it builds its index on the scope and returns a retriever, and the runner asks it for its depth.
- `search` is `everyWord` at the topK that the run asks. `similar` is `meaningAndWords` at topK 10, as the CLI asks for its `--limit`: the fusion window is the topK, so a deeper call would rank another top 10 than the CLI shows.
- `merged` asks `everyWord` for every match and `meaningAndWords` for as many, orders them with `fusedOrder`, and cuts the list to the topK that the run asks. Its passages carry no score: the runner scores each document by its place (#8198).

Why: the evaluation sets how deep a run reads, except where the depth changes what the CLI shows: `similar` keeps the CLI's 10.

## Moved, not copied: the test builder

`apps/eval/src/build-tests.ts` and `apps/eval/src/lookups.ts` → `build-collections.ts`, `backlog.ts`, `duplicate-notes.ts` and `agent-searches.ts`.

Ezz chose to move the builder (2026-12-10), without its listing job (#7837). The promptfoo eval is deleted (#8172), so the move was done. The builder was deleted on 2026-12-22, before the new framework's gold; until then `build-collections.ts` wrote the files with `TestCollection` of `@zukhruf/evals`, and `npx nx run eval-dataset:publish-snapshot` sent them to the private dataset (`hf upload --delete "*"`, #8180).
