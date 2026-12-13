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
import { wrapEmbeddingModel } from 'ai';

const QUERY_INSTRUCTION =
  'Instruct: Given a backlog search query, retrieve backlog items that describe the same work\nQuery:';

/** A model that the query side can wrap with QUERY_INSTRUCTION. */
export type WrappableModel = Parameters<typeof wrapEmbeddingModel>[0]['model'];

/**
 * The retrievers of every search over the search index: the CLI and the eval
 * rank with these same ones, so an eval score holds for what the CLI finds.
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
    // Qwen3-Embedding embeds a query after an instruction and a document
    // with none (its model card), so only the query side wraps the model;
    // the wrapper keeps the provider and model id of the stored vectors.
    model: wrapEmbeddingModel({
      model,
      middleware: {
        specificationVersion: 'v4',
        transformParams: async ({ params }) => ({
          ...params,
          values: params.values.map((value) => `${QUERY_INSTRUCTION}${value}`),
        }),
      },
    }),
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
