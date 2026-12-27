import type { System } from '@capricious/cli';
import type { Topics } from '@capricious/collections';
import { FieldCollapse, FusionRetriever } from '@zukhruf/retrieval';
import {
  OrMatch,
  SqliteBM25Retriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { indexCollection } from '../indexing/collection-index.ts';

// The top 100 of each of any-word-windows, any-word-windows-porter and any-word-windows-trigram, fused by reciprocal rank: BM25 over the items that hold any word of the query over windows of 1,024 of the embedder's tokens, 128 shared, each item ranked by its best window (MaxP), on one keyword index for each tokenizer.
export default async function anyWordWindowsTokenizers(
  collection: Topics,
  scope: AsyncDisposableStack,
  snapshot: string,
  // The fused heads' own type names a symbol that @zukhruf/retrieval does
  // not export, so declaration emit cannot name it.
): ReturnType<System> {
  const bySource = new FieldCollapse({ field: 'source' });
  const wordsIndex = await indexCollection(collection, scope, snapshot, {
    chunking: { maxTokens: 1024, overlapTokens: 128 },
  });
  const words = new SqliteBM25Retriever({
    matching: new OrMatch(
      new SqliteKeywordIndex({
        store: new SqlitePassageStore({
          database: wordsIndex.database,
          passages: wordsIndex.contract.passages,
          // Every other column, as the filter names them; no code reads them.
          metadata: (columns) => columns,
        }),
        table: wordsIndex.contract.index,
      }),
    ),
    grouping: bySource,
  });
  const stemsIndex = await indexCollection(collection, scope, snapshot, {
    chunking: { maxTokens: 1024, overlapTokens: 128 },
    tokenize: 'porter unicode61',
  });
  const stems = new SqliteBM25Retriever({
    matching: new OrMatch(
      new SqliteKeywordIndex({
        store: new SqlitePassageStore({
          database: stemsIndex.database,
          passages: stemsIndex.contract.passages,
          // Every other column, as the filter names them; no code reads them.
          metadata: (columns) => columns,
        }),
        table: stemsIndex.contract.index,
      }),
    ),
    grouping: bySource,
  });
  const trigramsIndex = await indexCollection(collection, scope, snapshot, {
    chunking: { maxTokens: 1024, overlapTokens: 128 },
    tokenize: 'trigram',
  });
  const trigrams = new SqliteBM25Retriever({
    matching: new OrMatch(
      new SqliteKeywordIndex({
        store: new SqlitePassageStore({
          database: trigramsIndex.database,
          passages: trigramsIndex.contract.passages,
          // Every other column, as the filter names them; no code reads them.
          metadata: (columns) => columns,
        }),
        table: trigramsIndex.contract.index,
      }),
    ),
    grouping: bySource,
  });
  return new FusionRetriever({
    retrievers: {
      words: { retriever: words },
      stems: { retriever: stems },
      trigrams: { retriever: trigrams },
    },
    rankWindowSize: 100,
  });
}
