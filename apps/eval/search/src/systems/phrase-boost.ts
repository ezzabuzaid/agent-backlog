import type { Topics } from '@capricious/collections';
import { FieldCollapse } from '@zukhruf/retrieval';
import {
  SqliteBM25Retriever,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { indexCollection } from '../indexing/collection-index.ts';
import { PhraseBoostMatch } from '../search/phrase-boost-match.ts';

// any-word-windows whose score also counts the query's words as one phrase and within 10 words of each other.
export default async function phraseBoost(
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
  return new SqliteBM25Retriever({
    matching: new PhraseBoostMatch({ store, table: contract.index }),
    grouping: new FieldCollapse({ field: 'source' }),
  });
}
