import type { Topics } from '@capricious/collections';
import { FieldCollapse } from '@zukhruf/retrieval';
import {
  SqliteBM25Retriever,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { fieldedIndex } from '../indexing/fielded-index.ts';
import { phraseBoost } from '../search/phrase-boost-match.ts';
import { TitleWeightMatch } from '../search/title-weight-match.ts';

// phrase-boost's query (any word, plus the words as one phrase and within 10 words of each other) over title-weight-2's columns title and body, the title column's bm25 weighed 2 times the body's.
export default async function mixTitlePhrase(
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
      titleWeight: 2,
      expression: phraseBoost,
    }),
    grouping: new FieldCollapse({ field: 'source' }),
  });
}
