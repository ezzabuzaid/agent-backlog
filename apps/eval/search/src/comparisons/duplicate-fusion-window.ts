import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/duplicate.ts';

// Does a fusion window of 100 rank the duplicate higher than items list --similar's
// window of 10?
export default {
  evaluation,
  split: 'test',
  design: {
    kind: 'many-to-one',
    baseline: 'similar',
    changes: ['similar-window-100'],
    primary: 'RR@10',
    secondaries: ['Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
