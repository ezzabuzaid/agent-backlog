import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-similar.ts';

// Does BM25 over any word of the query alone, the words half of
// items list --similar, find a relevant item in the top 5 more often than similar does today?
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'similar',
    changes: ['any-word'],
    primary: 'Success(rel=2)@5',
    secondaries: ['RR(rel=2)@10', 'Success(rel=2)@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
