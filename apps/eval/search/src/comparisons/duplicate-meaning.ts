import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/duplicate.ts';

// Does the search by meaning alone rank the duplicate higher than `similar`,
// which fuses it with the search by words, does?
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'similar',
    changes: ['meaning'],
    primary: 'RR@10',
    secondaries: ['Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
