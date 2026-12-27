import type { System } from '@capricious/cli';
import type { Topics } from '@capricious/collections';
import { FieldCollapse } from '@zukhruf/retrieval';
import {
  OrMatch,
  SqliteBM25Retriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { indexCollection } from '../indexing/collection-index.ts';

// any-word-windows with only BM25's k1 and b set: k1 at 1.2,
// SqliteBM25Retriever's default, and b, how much a long window loses, at 0.3
// and 0.5. Its default b is 0.75, so that point is any-word-windows itself and
// the grid leaves it out.
function anyWordWindows(k1: number, b: number): System {
  return async (collection: Topics, scope, snapshot) => {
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
    const keywordIndex = new SqliteKeywordIndex({
      store,
      table: contract.index,
    });
    return new SqliteBM25Retriever({
      matching: new OrMatch(keywordIndex),
      grouping: new FieldCollapse({ field: 'source' }),
      k1,
      b,
    });
  };
}

export const anyWordWindowsGrid = {
  'any-word-windows-k1-1.2-b-0.3': anyWordWindows(1.2, 0.3),
  'any-word-windows-k1-1.2-b-0.5': anyWordWindows(1.2, 0.5),
};
