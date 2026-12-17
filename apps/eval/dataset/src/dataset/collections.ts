import { Qrels, type SplitData, TestCollection } from '@zukhruf/evals/ranking';

import type { Pair } from '../sources/backlog.ts';

export function pairsCollection(
  corpus: SplitData['corpus'],
  pairs: readonly Pair[],
  { ignoreIdenticalIds }: { readonly ignoreIdenticalIds: boolean },
): TestCollection {
  return new TestCollection({
    ignoreIdenticalIds,
    corpus,
    queries: new Map(pairs.map(({ queryId, query }) => [queryId, query])),
    qrels: new Qrels(
      new Map(
        pairs.map(({ queryId, answer }) => [
          queryId,
          new Map([[String(answer), 1]]),
        ]),
      ),
    ),
  });
}
