import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-similar.ts';

// #7515's rule for the lookups that ran items list --similar: a relevant item
// ranks in the top 5 at least as often as under `similar`, the method of the
// command the agent used, with the embedding model that command has today.
// Exploratory on dev; test confirms once.
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'similar',
    changes: ['search', 'merged'],
    primary: 'Success(rel=2)@5',
    secondaries: ['RR(rel=2)@10', 'Success(rel=2)@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
