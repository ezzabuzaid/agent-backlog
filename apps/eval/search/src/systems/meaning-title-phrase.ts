import type { System } from '@capricious/cli';
import type { Topics } from '@capricious/collections';
import { FieldCollapse, FusionRetriever } from '@zukhruf/retrieval';
import {
  MemoryExactSearch,
  SqliteBM25Retriever,
  SqliteEmbeddingRetriever,
  SqlitePassageStore,
  SqlitePassageVectors,
} from '@zukhruf/retrieval/sqlite';

import { indexVectors } from '../indexing/collection-index.ts';
import { fieldedIndex } from '../indexing/fielded-index.ts';
import { phraseBoost } from '../search/phrase-boost-match.ts';
import { TitleWeightMatch } from '../search/title-weight-match.ts';

// The top 100 of meaning-windows and the top 100 of mix-title-phrase, fused by reciprocal rank: similar-window-100-windows whose words half weighs the title 2 times and counts the query's words as one phrase and within 10 words of each other.
export default async function meaningTitlePhrase(
  collection: Topics,
  scope: AsyncDisposableStack,
  snapshot: string,
  // The fused heads' own type names a symbol that @zukhruf/retrieval does
  // not export, so declaration emit cannot name it.
): ReturnType<System> {
  const bySource = new FieldCollapse({ field: 'source' });
  const vectorsIndex = await indexVectors(collection, scope, snapshot, {
    chunking: { maxTokens: 1024, overlapTokens: 128 },
  });
  const meaning = new SqliteEmbeddingRetriever({
    search: new MemoryExactSearch(
      new SqlitePassageVectors({
        store: new SqlitePassageStore({
          database: vectorsIndex.database,
          passages: vectorsIndex.contract.passages,
          // Every other column, as the filter names them; no code reads them.
          metadata: (columns) => columns,
        }),
        table: vectorsIndex.contract.vectors,
      }),
    ),
    model: vectorsIndex.model,
    grouping: bySource,
  });
  const wordsIndex = await fieldedIndex(collection, scope, snapshot);
  const titleAndPhrase = new SqliteBM25Retriever({
    matching: new TitleWeightMatch({
      store: new SqlitePassageStore({
        database: wordsIndex.database,
        passages: wordsIndex.passages,
        // Every other column, as the filter names them; no code reads them.
        metadata: (columns) => columns,
      }),
      table: wordsIndex.index,
      titleWeight: 2,
      expression: phraseBoost,
    }),
    grouping: bySource,
  });
  return new FusionRetriever({
    retrievers: {
      meaning: { retriever: meaning },
      titleAndPhrase: { retriever: titleAndPhrase },
    },
    rankWindowSize: 100,
  });
}
