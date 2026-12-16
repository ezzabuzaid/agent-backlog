import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-search.ts';

// Does putting first the items that the lookup's session wrote before the
// lookup find the opened item in the top 5 more often than any-word-windows
// does? Sessions are recorded from 2026-11-26 on, so before then no item is
// touched and the systems rank as any-word-windows.
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'any-word-windows',
    changes: ['touched-tiebreak', 'touched-0.5', 'touched-1', 'touched-2'],
    primary: 'Success@5',
    secondaries: ['RR@10', 'Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
