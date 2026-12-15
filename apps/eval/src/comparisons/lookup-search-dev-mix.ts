import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-search.ts';

// Does a combination of the screens' winners (title-weight-2, phrase-boost,
// touched-0.5) find the opened item in the top 5 more often than
// any-word-windows does? Each pair and all three (#8281 family 4).
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'any-word-windows',
    changes: [
      'mix-title-phrase',
      'mix-title-touched',
      'mix-phrase-touched',
      'mix-all',
    ],
    primary: 'Success@5',
    secondaries: ['RR@10', 'Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
