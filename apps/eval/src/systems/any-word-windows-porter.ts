import type { TestCollection } from '@zukhruf/evals/ranking';
import { FieldCollapse } from '@zukhruf/retrieval';
import {
  OrMatch,
  SqliteBM25Retriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { indexCollection } from '../indexing/collection-index.ts';

// BM25 over the items that hold any word of the query over windows of 1,024 of the embedder's tokens, 128 shared, each item ranked by its best window (MaxP), on a keyword index tokenized 'porter unicode61'.
export default async function anyWordWindowsPorter(
  collection: TestCollection,
  scope: AsyncDisposableStack,
  snapshot: string,
) {
  const { database, contract } = await indexCollection(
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
  return new SqliteBM25Retriever({
    matching: new OrMatch(keywordIndex),
    grouping: new FieldCollapse({ field: 'source' }),
  });
}
