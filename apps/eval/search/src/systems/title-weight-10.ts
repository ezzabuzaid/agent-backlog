import type { Topics } from '@capricious/collections';
import { FieldCollapse } from '@zukhruf/retrieval';
import {
  SqliteBM25Retriever,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { fieldedIndex } from '../indexing/fielded-index.ts';
import { TitleWeightMatch, anyWord } from '../search/title-weight-match.ts';

// any-word-windows over the columns title and body of each window (the body without the title), the title column's bm25 weighed 10 times the body's.
export default async function titleWeight10(
  collection: Topics,
  scope: AsyncDisposableStack,
  snapshot: string,
) {
  const { database, passages, index } = await fieldedIndex(
    collection,
    scope,
    snapshot,
  );
  const store = new SqlitePassageStore({
    database,
    passages,
    // Every other column, as the filter names them; no code reads them.
    metadata: (columns) => columns,
  });
  return new SqliteBM25Retriever({
    matching: new TitleWeightMatch({
      store,
      table: index,
      titleWeight: 10,
      expression: anyWord,
    }),
    grouping: new FieldCollapse({ field: 'source' }),
  });
}
