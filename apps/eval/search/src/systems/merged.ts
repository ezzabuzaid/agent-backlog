import type { Topics } from '@capricious/collections';
import {
  FusionRetriever,
  type RetrieveOptions,
  type Retriever,
  type StoredPassage,
} from '@zukhruf/retrieval';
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

import { indexVectors } from '../indexing/collection-index.ts';
import { fusedOrder } from '../search/fused-order.ts';

// The merge candidate: the items of `items list --query`, ranked by `similar`.
export default async function merged(
  collection: Topics,
  scope: AsyncDisposableStack,
  snapshot: string,
) {
  const { database, contract, model, passageCount } = await indexVectors(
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
    model,
  });
  const everyWord = new SqliteBM25Retriever({
    matching: new AndMatch(keywordIndex),
  });
  const meaningAndWords = new FusionRetriever({
    retrievers: {
      meaning: { retriever: meaning },
      words: { retriever: anyWord },
    },
  });
  return {
    unavailable: [...everyWord.unavailable, ...meaningAndWords.unavailable],
    async retrieve(
      query: string,
      options: RetrieveOptions<StoredPassage> = {},
    ) {
      const { filter, signal } = options;
      const matched = await everyWord.retrieve(query, {
        topK: passageCount,
        filter,
        signal,
      });
      if (matched.passages.length === 0) return matched;
      const fused = await meaningAndWords.retrieve(query, {
        topK: matched.passages.length,
        filter,
        signal,
      });
      const passages = new Map(
        matched.passages.map(({ passage }) => [passage.id, passage]),
      );
      const order = fusedOrder(
        [...passages.keys()],
        fused.passages.map(({ passage }) => passage.id),
      ).slice(0, options.topK);
      return {
        passages: order.flatMap((id) => {
          const passage = passages.get(id);
          return passage === undefined ? [] : [{ passage }];
        }),
        failures: new Map([...matched.failures, ...fused.failures]),
      };
    },
  } satisfies Retriever<string, StoredPassage>;
}
