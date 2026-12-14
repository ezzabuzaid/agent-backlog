import type { System } from '@capricious/cli';
import type { TestCollection } from '@zukhruf/evals/ranking';
import { FieldCollapse, FusionRetriever } from '@zukhruf/retrieval';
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

// `agent-backlog list --similar` at its topK 10 over windows of 1,024 of the embedder's tokens, 128 shared, each item ranked by its best window (MaxP), on a keyword index tokenized 'porter unicode61'.
export default async function similarWindowsPorter(
  collection: TestCollection,
  scope: AsyncDisposableStack,
  snapshot: string,
  // The fused heads' own type names a symbol that @zukhruf/retrieval does
  // not export, so declaration emit cannot name it.
): ReturnType<System> {
  const { database, contract, model } = await indexCollection(
    collection,
    scope,
    snapshot,
    {
      chunking: { maxTokens: 1024, overlapTokens: 128 },
      tokenize: 'porter unicode61',
    },
  );
  const store = new SqlitePassageStore({
    database,
    passages: contract.passages,
    // Every other column, as the filter names them; no code reads them.
    metadata: (columns) => columns,
  });
  const keywordIndex = new SqliteKeywordIndex({ store, table: contract.index });
  const bySource = new FieldCollapse({ field: 'source' });
  const anyWord = new SqliteBM25Retriever({
    matching: new OrMatch(keywordIndex),
    grouping: bySource,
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
    grouping: bySource,
  });
  const meaningAndWords = new FusionRetriever({
    retrievers: {
      meaning: { retriever: meaning },
      words: { retriever: anyWord },
    },
  });
  return {
    retrieve: (
      query: string,
      options?: Parameters<typeof meaningAndWords.retrieve>[1],
    ) => meaningAndWords.retrieve(query, { ...options, topK: 10 }),
  };
}
