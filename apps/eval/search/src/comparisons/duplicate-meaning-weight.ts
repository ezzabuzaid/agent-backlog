import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/duplicate.ts';

// Does weighing meaning half of words, or 2 times words, rank the duplicate
// higher than similar-window-100-windows, which weighs both alike, does?
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'similar-window-100-windows',
    changes: [
      'similar-window-100-windows-meaning-weight-0.5',
      'similar-window-100-windows-meaning-weight-2',
    ],
    primary: 'RR@10',
    secondaries: ['Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
