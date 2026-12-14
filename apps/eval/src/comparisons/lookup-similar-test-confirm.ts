import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-similar-test.ts';

// Pre-registered on 2026-12-12 from the dev half (a8088d8), before test ran:
// does the dev winner, similar-windows-porter, find the opened item in the
// top 5 at least as often as list --similar on the unseen test half?
export default {
  evaluation,
  design: {
    kind: 'many-to-one',
    baseline: 'similar',
    changes: ['similar-windows-porter'],
    primary: 'S@5',
    secondaries: ['MRR@10', 'S@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
