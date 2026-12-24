import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/duplicate.ts';

// Does scoring an item by the sum of its windows rank the duplicate higher than
// any-word-windows, which scores it by its best window, does?
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'any-word-windows',
    changes: ['any-word-windows-sum'],
    primary: 'RR@10',
    secondaries: ['Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
