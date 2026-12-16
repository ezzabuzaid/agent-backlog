import type { System } from '@capricious/cli';
import type { Topics } from '@zukhruf/evals/ranking';
import type { QueryType } from '@zukhruf/retrieval';
import {
  AndMatch,
  OrMatch,
  SqliteBM25Retriever,
  SqliteKeywordIndex,
  SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import { indexCollection } from '../indexing/collection-index.ts';

// #8567's grid of Lucene BM25's k1 {0.6, 0.9, 1.2, 1.5, 2} and b {0.3, 0.5,
// 0.75, 0.9} over the two retrievers of packages/search: `search` (every word,
// list --search) and `any-word` (any word, list --similar's words half). Each
// point is that system with only k1 and b set. 1.2/0.75 is
// SqliteBM25Retriever's default, so that point is the system itself and the
// grid leaves it out. wrap turns each point into a system of the evaluation's
// queries, such as byText for the lookups.
function bm25(
  matching: typeof AndMatch | typeof OrMatch,
  k1: number,
  b: number,
): System {
  return async (collection: Topics, scope, snapshot) => {
    const { database, contract } = await indexCollection(
      collection,
      scope,
      snapshot,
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
      matching: new matching(keywordIndex),
      k1,
      b,
    });
  };
}

export function everyWordGrid<Q extends QueryType>(
  wrap: (system: System) => System<Q>,
) {
  const at = (k1: number, b: number) => wrap(bm25(AndMatch, k1, b));
  return {
    'search-k1-0.6-b-0.3': at(0.6, 0.3),
    'search-k1-0.6-b-0.5': at(0.6, 0.5),
    'search-k1-0.6-b-0.75': at(0.6, 0.75),
    'search-k1-0.6-b-0.9': at(0.6, 0.9),
    'search-k1-0.9-b-0.3': at(0.9, 0.3),
    'search-k1-0.9-b-0.5': at(0.9, 0.5),
    'search-k1-0.9-b-0.75': at(0.9, 0.75),
    'search-k1-0.9-b-0.9': at(0.9, 0.9),
    'search-k1-1.2-b-0.3': at(1.2, 0.3),
    'search-k1-1.2-b-0.5': at(1.2, 0.5),
    'search-k1-1.2-b-0.9': at(1.2, 0.9),
    'search-k1-1.5-b-0.3': at(1.5, 0.3),
    'search-k1-1.5-b-0.5': at(1.5, 0.5),
    'search-k1-1.5-b-0.75': at(1.5, 0.75),
    'search-k1-1.5-b-0.9': at(1.5, 0.9),
    'search-k1-2-b-0.3': at(2, 0.3),
    'search-k1-2-b-0.5': at(2, 0.5),
    'search-k1-2-b-0.75': at(2, 0.75),
    'search-k1-2-b-0.9': at(2, 0.9),
  };
}

export function anyWordGrid<Q extends QueryType>(
  wrap: (system: System) => System<Q>,
) {
  const at = (k1: number, b: number) => wrap(bm25(OrMatch, k1, b));
  return {
    'any-word-k1-0.6-b-0.3': at(0.6, 0.3),
    'any-word-k1-0.6-b-0.5': at(0.6, 0.5),
    'any-word-k1-0.6-b-0.75': at(0.6, 0.75),
    'any-word-k1-0.6-b-0.9': at(0.6, 0.9),
    'any-word-k1-0.9-b-0.3': at(0.9, 0.3),
    'any-word-k1-0.9-b-0.5': at(0.9, 0.5),
    'any-word-k1-0.9-b-0.75': at(0.9, 0.75),
    'any-word-k1-0.9-b-0.9': at(0.9, 0.9),
    'any-word-k1-1.2-b-0.3': at(1.2, 0.3),
    'any-word-k1-1.2-b-0.5': at(1.2, 0.5),
    'any-word-k1-1.2-b-0.9': at(1.2, 0.9),
    'any-word-k1-1.5-b-0.3': at(1.5, 0.3),
    'any-word-k1-1.5-b-0.5': at(1.5, 0.5),
    'any-word-k1-1.5-b-0.75': at(1.5, 0.75),
    'any-word-k1-1.5-b-0.9': at(1.5, 0.9),
    'any-word-k1-2-b-0.3': at(2, 0.3),
    'any-word-k1-2-b-0.5': at(2, 0.5),
    'any-word-k1-2-b-0.75': at(2, 0.75),
    'any-word-k1-2-b-0.9': at(2, 0.9),
  };
}
