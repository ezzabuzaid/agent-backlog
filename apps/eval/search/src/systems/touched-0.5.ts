import type { Topics } from '@zukhruf/evals/ranking';
import { FieldCollapse } from '@zukhruf/retrieval';
import {
  OrMatch,
  SqliteBM25Retriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { dataset } from '../collections/agent-backlog.ts';
import { indexCollection } from '../indexing/collection-index.ts';
import { readItemHistory } from '../search/item-history.ts';
import type { LookupQuery } from '../search/lookup-query.ts';
import { SignalRerank, touched } from '../search/signal-rerank.ts';

// any-word-windows' top 100 by its score over the lookup's top score plus 0.5 for the items that the lookup's session wrote before the lookup.
export default async function touched05(
  collection: Topics<LookupQuery>,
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
  const anyWordWindows = new SqliteBM25Retriever({
    matching: new OrMatch(keywordIndex),
    grouping: new FieldCollapse({ field: 'source' }),
  });
  return new SignalRerank({
    retriever: anyWordWindows,
    signal: touched(await readItemHistory(dataset)),
    blend: { kind: 'boost', weight: 0.5 },
  });
}
