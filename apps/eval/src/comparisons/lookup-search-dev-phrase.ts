import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-search.ts';

// Does a bonus for the query's words side by side or close together
// (phrase-boost), or letting only the rarer words find the items (common
// terms), find the opened item in the top 5 more often than any-word-windows does?
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'any-word-windows',
    changes: ['phrase-boost', 'common-terms-0.01', 'common-terms-0.05'],
    primary: 'Success@5',
    secondaries: ['RR@10', 'Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
