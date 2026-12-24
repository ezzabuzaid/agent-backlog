import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/duplicate.ts';

// #7515's pre-registered check for duplicates: MRR and recall at least as good
// as `similar`, the method and the embedding model of items list --similar.
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'similar',
    changes: ['search', 'merged'],
    primary: 'RR@10',
    secondaries: ['Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
