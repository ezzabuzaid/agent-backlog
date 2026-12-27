import type { Topics } from '@capricious/collections';
import { FieldCollapse, SumScore } from '@zukhruf/retrieval';
import {
  OrMatch,
  SqliteBM25Retriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { indexCollection } from '../indexing/collection-index.ts';

// BM25 over the items that hold any word of the query over windows of 1,024 of the embedder's tokens, 128 shared, each item ranked by the sum of the scores of its windows that hold a word (SumP).
export default async function anyWordWindowsSum(
  collection: Topics,
  scope: AsyncDisposableStack,
  snapshot: string,
) {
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
  return new SqliteBM25Retriever({
    matching: new OrMatch(keywordIndex),
    grouping: new FieldCollapse({
      field: 'source',
      groupScore: new SumScore(),
    }),
  });
}
