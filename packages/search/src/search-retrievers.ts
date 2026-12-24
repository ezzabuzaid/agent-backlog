import type { DatabaseSync } from 'node:sqlite';

import type { SqliteContract } from '@eltjs/vectorizer/sqlite';
import { FusionRetriever } from '@zukhruf/retrieval';
import {
  AndMatch,
  MemoryExactSearch,
  OrMatch,
  SqliteBM25Retriever,
  SqliteEmbeddingRetriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
  SqlitePassageVectors,
} from '@zukhruf/retrieval/sqlite';
import type { wrapEmbeddingModel } from 'ai';

/** A model that the index can wrap to cut each item. */
export type WrappableModel = Parameters<typeof wrapEmbeddingModel>[0]['model'];

/**
 * The retrievers of every search over the search index. apps/eval/search builds
 * its own copy in each system file, so mirror a change there (#7843).
 */
export function searchRetrievers(options: {
  readonly database: DatabaseSync;
  readonly contract: SqliteContract;
  readonly model: WrappableModel;
}) {
  const { database, contract, model } = options;
  const store = new SqlitePassageStore({
    database,
    passages: contract.passages,
    // Every other column, as the filter names them; no code reads them.
    metadata: (columns) => columns,
  });
  const keywordIndex = new SqliteKeywordIndex({ store, table: contract.index });
  const anyWord = new SqliteBM25Retriever({
    matching: new OrMatch(keywordIndex),
  });
  const meaning = new SqliteEmbeddingRetriever({
    search: new MemoryExactSearch(
      new SqlitePassageVectors({ store, table: contract.vectors }),
    ),
    model,
  });
  return {
    everyWord: new SqliteBM25Retriever({
      matching: new AndMatch(keywordIndex),
    }),
    anyWord,
    meaning,
    meaningAndWords: new FusionRetriever({
      retrievers: {
        meaning: { retriever: meaning },
        words: { retriever: anyWord },
      },
    }),
  };
}
