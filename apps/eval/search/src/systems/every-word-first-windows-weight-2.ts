import type { System } from '@capricious/cli';
import type { Topics } from '@capricious/collections';
import { FieldCollapse, FusionRetriever } from '@zukhruf/retrieval';
import {
  AndMatch,
  OrMatch,
  SqliteBM25Retriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { indexCollection } from '../indexing/collection-index.ts';

// The top 100 of search-windows (one window holds every word of the query) and the top 100 of any-word-windows, fused by reciprocal rank, over windows of 1,024 of the embedder's tokens, 128 shared, each item ranked by its best window (MaxP), a place in search-windows weighed 2 times one in any-word-windows.
export default async function everyWordFirstWindowsWeight2(
  collection: Topics,
  scope: AsyncDisposableStack,
  snapshot: string,
  // The fused heads' own type names a symbol that @zukhruf/retrieval does
  // not export, so declaration emit cannot name it.
): ReturnType<System> {
  const { database, contract } = await indexCollection(
    collection,
    scope,
    snapshot,
    {
      chunking: { maxTokens: 1024, overlapTokens: 128 },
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
  const everyWord = new SqliteBM25Retriever({
    matching: new AndMatch(keywordIndex),
    grouping: bySource,
  });
  const anyWord = new SqliteBM25Retriever({
    matching: new OrMatch(keywordIndex),
    grouping: bySource,
  });
  return new FusionRetriever({
    retrievers: {
      everyWord: { retriever: everyWord, weight: 2 },
      anyWord: { retriever: anyWord },
    },
    rankWindowSize: 100,
  });
}
