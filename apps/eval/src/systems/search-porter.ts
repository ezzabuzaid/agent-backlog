import type { TestCollection } from '@zukhruf/evals/ranking';
import {
  AndMatch,
  SqliteBM25Retriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { indexCollection } from '../indexing/collection-index.ts';

// `agent-backlog list --search` on a keyword index tokenized 'porter
// unicode61', not unicode61: English stemming, so 'retries' matches 'retry'.
export default async function searchPorter(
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
  return new SqliteBM25Retriever({ matching: new AndMatch(keywordIndex) });
}
