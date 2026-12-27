import type { System } from '@capricious/cli';
import type { Topics } from '@capricious/collections';
import {
  FieldCollapse,
  FusionRetriever,
  ScoreFusion,
  distributionBased,
  sum,
} from '@zukhruf/retrieval';
import {
  MemoryExactSearch,
  OrMatch,
  SqliteBM25Retriever,
  SqliteEmbeddingRetriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
  SqlitePassageVectors,
} from '@zukhruf/retrieval/sqlite';

import { indexVectors } from '../indexing/collection-index.ts';

// similar-window-100-windows fused by score, not by rank: each list's scores rescaled so its mean less 3 standard deviations is 0 and its mean plus 3 is 1, then summed (Qdrant's dbsf).
export default async function similarWindow100WindowsDistributionBased(
  collection: Topics,
  scope: AsyncDisposableStack,
  snapshot: string,
  // The fused heads' own type names a symbol that @zukhruf/retrieval does
  // not export, so declaration emit cannot name it.
): ReturnType<System> {
  const { database, contract, model } = await indexVectors(
    collection,
    scope,
    snapshot,
    { chunking: { maxTokens: 1024, overlapTokens: 128 } },
  );
  const store = new SqlitePassageStore({
    database,
    passages: contract.passages,
    // Every other column, as the filter names them; no code reads them.
    metadata: (columns) => columns,
  });
  const keywordIndex = new SqliteKeywordIndex({ store, table: contract.index });
  const bySource = new FieldCollapse({ field: 'source' });
  const anyWord = new SqliteBM25Retriever({
    matching: new OrMatch(keywordIndex),
    grouping: bySource,
  });
  const meaning = new SqliteEmbeddingRetriever({
    search: new MemoryExactSearch(
      new SqlitePassageVectors({ store, table: contract.vectors }),
    ),
    model,
    grouping: bySource,
  });
  return new FusionRetriever({
    retrievers: {
      meaning: { retriever: meaning },
      words: { retriever: anyWord },
    },
    fusion: new ScoreFusion({
      normalizer: distributionBased(),
      combination: sum(),
    }),
    rankWindowSize: 100,
  });
}
