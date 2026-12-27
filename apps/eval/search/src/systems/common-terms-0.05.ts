import type { Topics } from '@capricious/collections';
import { FieldCollapse } from '@zukhruf/retrieval';
import {
  CommonTermsMatch,
  SqliteBM25Retriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { indexCollection } from '../indexing/collection-index.ts';

// any-word-windows whose words in more than 5% of the items only add to the score of the items that rarer words find.
export default async function commonTerms005(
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
    matching: new CommonTermsMatch(keywordIndex, { cutoffFrequency: 0.05 }),
    grouping: new FieldCollapse({ field: 'source' }),
  });
}
