import type { TestCollection } from '@zukhruf/evals/ranking';
import { FusionRetriever } from '@zukhruf/retrieval';
import {
  MemoryExactSearch,
  OrMatch,
  SqliteBM25Retriever,
  SqliteEmbeddingRetriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
  SqlitePassageVectors,
} from '@zukhruf/retrieval/sqlite';
import { wrapEmbeddingModel } from 'ai';

import { indexCollection } from '../indexing/collection-index.ts';

const QUERY_INSTRUCTION =
  'Instruct: Given a backlog search query, retrieve backlog items that describe the same work\nQuery:';

// `agent-backlog list --similar` with a fusion window of 100: each retriever
// gives its top 100 before the fusion, not the CLI's top 10, so an item that
// one retriever ranks 11th to 100th can still reach the fused top 10.
export default async function similarWindow100(
  collection: TestCollection,
  scope: AsyncDisposableStack,
  snapshot: string,
) {
  const { database, contract, model } = await indexCollection(
    collection,
    scope,
    snapshot,
  );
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
  return new FusionRetriever({
    retrievers: {
      meaning: { retriever: meaning },
      words: { retriever: anyWord },
    },
    rankWindowSize: 100,
  });
}
