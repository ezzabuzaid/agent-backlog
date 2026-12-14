import type { TestCollection } from '@zukhruf/evals/ranking';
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
import { wrapEmbeddingModel } from 'ai';

import { indexCollection } from '../indexing/collection-index.ts';
import { fusedOrder } from '../search/fused-order.ts';

const QUERY_INSTRUCTION =
  'Instruct: Given a backlog search query, retrieve backlog items that describe the same work\nQuery:';

// The merge candidate: the items of `list --search`, ranked by
// `list --similar`.
export default async function merged(
  collection: TestCollection,
  scope: AsyncDisposableStack,
  snapshot: string,
) {
  const { database, contract, model, passageCount } = await indexCollection(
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
        // The rank as a score, best highest, for a reader that sorts by it.
        passages: order.flatMap((id, rank) => {
          const passage = passages.get(id);
          return passage === undefined
            ? []
            : [{ passage, score: order.length - rank }];
        }),
        failures: new Map([...matched.failures, ...fused.failures]),
      };
    },
  } satisfies Retriever<string, StoredPassage>;
}
