import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-similar.ts';

// Does fusing meaning and words by their scores, min-max or distribution-based,
// find a relevant item in the top 5 more often than similar-window-100-windows,
// which fuses them by reciprocal rank, does?
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'similar-window-100-windows',
    changes: [
      'similar-window-100-windows-min-max',
      'similar-window-100-windows-distribution-based',
    ],
    primary: 'Success(rel=2)@5',
    secondaries: ['RR(rel=2)@10', 'Success(rel=2)@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
