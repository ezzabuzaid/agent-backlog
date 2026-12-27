import type { System } from '@capricious/cli';
import type { Topics } from '@capricious/collections';
import { EmbeddingRerankRetriever, FieldCollapse } from '@zukhruf/retrieval';
import {
  OrMatch,
  SqliteBM25Retriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { indexVectors } from '../indexing/collection-index.ts';

// any-word-windows' top 100, reranked by the cosine similarity of the query's vector and the vector of the window that ranked each item.
export default async function anyWordWindowsMeaningReranked(
  collection: Topics,
  scope: AsyncDisposableStack,
  snapshot: string,
  // The reranked heads' own type names a symbol that @zukhruf/retrieval does
  // not export, so declaration emit cannot name it.
): ReturnType<System> {
  const { database, contract, model } = await indexVectors(
    collection,
    scope,
    snapshot,
    { chunking: { maxTokens: 1024, overlapTokens: 128 } },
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
    grouping: new FieldCollapse({ field: 'source' }),
  });
  return new EmbeddingRerankRetriever({
    retriever: anyWord,
    model,
    rankWindowSize: 100,
  });
}
