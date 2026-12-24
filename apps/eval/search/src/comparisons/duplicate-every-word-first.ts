import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/duplicate.ts';

// Does fusing the windows that hold every word of the query with those that
// hold any, at equal weight or with every word weighed 2 times, rank the
// duplicate higher than any-word-windows does?
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'any-word-windows',
    changes: ['every-word-first-windows', 'every-word-first-windows-weight-2'],
    primary: 'RR@10',
    secondaries: ['Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
