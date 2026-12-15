import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-search.ts';

// Does putting first the items created shortly before the lookup find the
// opened item in the top 5 more often than any-word-windows does? The scale
// is the age at which the boost halves.
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'any-word-windows',
    changes: ['recency-7d', 'recency-30d', 'recency-90d'],
    primary: 'Success@5',
    secondaries: ['RR@10', 'Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
