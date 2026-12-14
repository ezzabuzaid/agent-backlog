import type { TestCollection } from '@zukhruf/evals/ranking';
import {
  OrMatch,
  SqliteBM25Retriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { indexCollection } from '../indexing/collection-index.ts';

// BM25 over the items that hold any word of the query over a keyword index tokenized 'porter unicode61'.
export default async function anyWordPorter(
  collection: TestCollection,
  scope: AsyncDisposableStack,
  snapshot: string,
) {
  const { database, contract } = await indexCollection(
    collection,
    scope,
    snapshot,
    {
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
  return new SqliteBM25Retriever({ matching: new OrMatch(keywordIndex) });
}
