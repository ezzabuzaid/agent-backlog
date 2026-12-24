import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-search.ts';

// Does weighing a hit in the item's title above a hit in its text find a
// relevant item in the top 5 more often than any-word-windows does? title-weight-1
// is the control for the move from one column to two.
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'any-word-windows',
    changes: [
      'title-weight-1',
      'title-weight-2',
      'title-weight-3',
      'title-weight-5',
      'title-weight-10',
    ],
    primary: 'Success(rel=2)@5',
    secondaries: ['RR(rel=2)@10', 'Success(rel=2)@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
