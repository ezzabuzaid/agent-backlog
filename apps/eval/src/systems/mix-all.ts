import type { Topics } from '@zukhruf/evals/ranking';
import { FieldCollapse } from '@zukhruf/retrieval';
import {
  SqliteBM25Retriever,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { dataset } from '../collections/agent-backlog.ts';
import { fieldedIndex } from '../indexing/fielded-index.ts';
import { readItemHistory } from '../search/item-history.ts';
import { type LookupQuery, textTopics } from '../search/lookup-query.ts';
import { phraseBoost } from '../search/phrase-boost-match.ts';
import { SignalRerank, touched } from '../search/signal-rerank.ts';
import { TitleWeightMatch } from '../search/title-weight-match.ts';

// mix-title-phrase's top 100 by its score over the lookup's top score plus 0.5 for the items that the lookup's session wrote before the lookup.
export default async function mixAll(
  collection: Topics<LookupQuery>,
  scope: AsyncDisposableStack,
  snapshot: string,
) {
  const { database, passages, index } = await fieldedIndex(
    textTopics(collection),
    scope,
    snapshot,
  );
  const store = new SqlitePassageStore({
    database,
    passages,
    // Every other column, as the filter names them; no code reads them.
    metadata: (columns) => columns,
  });
  const mixTitlePhrase = new SqliteBM25Retriever({
    matching: new TitleWeightMatch({
      store,
      table: index,
      titleWeight: 2,
      expression: phraseBoost,
    }),
    grouping: new FieldCollapse({ field: 'source' }),
  });
  return new SignalRerank({
    retriever: mixTitlePhrase,
    signal: touched(await readItemHistory(dataset)),
    blend: { kind: 'boost', weight: 0.5 },
  });
}
