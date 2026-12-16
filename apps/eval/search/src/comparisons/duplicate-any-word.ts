import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/duplicate.ts';

// Does BM25 over any word of the query alone, the words half of
// items list --similar, rank the duplicate higher than similar does today?
export default {
  evaluation,
  split: 'test',
  design: {
    kind: 'many-to-one',
    baseline: 'similar',
    changes: ['any-word'],
    primary: 'RR@10',
    secondaries: ['Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
