import type { Topics } from '@zukhruf/evals/ranking';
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

import { indexVectors } from '../indexing/collection-index.ts';

// The method of `agent-backlog items list --similar`, with this app's own
// embedding model (indexing/embedding-model.ts), not the CLI's: the items most
// like the text by meaning and by words. The CLI's command embeds with
// Qwen3-Embedding-0.6B on a local server and is off (#9458). The CLI
// asks for its --limit, 10 by default, and the fusion window is that topK, so a
// deeper run would rank another top 10 than the CLI shows.
export default async function similar(
  collection: Topics,
  scope: AsyncDisposableStack,
  snapshot: string,
) {
  const { database, contract, model } = await indexVectors(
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
