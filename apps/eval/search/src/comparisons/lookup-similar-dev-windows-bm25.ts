import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-similar.ts';

// Does a lower b, which takes less score from a long window, find a relevant
// item in the top 5 more often than any-word-windows does at b 0.75?
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'any-word-windows',
    changes: ['any-word-windows-k1-1.2-b-0.3', 'any-word-windows-k1-1.2-b-0.5'],
    primary: 'Success(rel=2)@5',
    secondaries: ['RR(rel=2)@10', 'Success(rel=2)@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
