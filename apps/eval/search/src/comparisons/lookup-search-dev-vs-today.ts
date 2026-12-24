import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-search.ts';

// #7515's rule for the lookups that ran items list --query: a relevant item
// ranks in the top 5 at least as often as under the command the agent used.
// Exploratory on dev; test confirms once.
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'search',
    changes: ['similar', 'merged'],
    primary: 'Success(rel=2)@5',
    secondaries: ['RR(rel=2)@10', 'Success(rel=2)@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
