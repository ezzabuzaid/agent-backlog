import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-similar.ts';

// Does a words half that weighs the title and counts the phrase find a relevant
// item in the top 5 more often than the plain any-word half of
// similar-window-100-windows does?
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'similar-window-100-windows',
    changes: ['meaning-title-phrase'],
    primary: 'Success(rel=2)@5',
    secondaries: ['RR(rel=2)@10', 'Success(rel=2)@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
