import type { Topics } from '@capricious/collections';
import { FieldCollapse } from '@zukhruf/retrieval';
import {
  MemoryExactSearch,
  SqliteEmbeddingRetriever,
  SqlitePassageStore,
  SqlitePassageVectors,
} from '@zukhruf/retrieval/sqlite';

import { indexVectors } from '../indexing/collection-index.ts';

// `meaning` over windows of 1,024 of the embedder's tokens, 128 shared, each item ranked by its best window (MaxP).
export default async function meaningWindows(
  collection: Topics,
  scope: AsyncDisposableStack,
  snapshot: string,
) {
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
  return new SqliteEmbeddingRetriever({
    search: new MemoryExactSearch(
      new SqlitePassageVectors({ store, table: contract.vectors }),
    ),
    model,
    grouping: new FieldCollapse({ field: 'source' }),
  });
}
