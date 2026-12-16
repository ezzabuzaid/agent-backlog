import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-search.ts';

// Does BM25 over any word of the query alone, the words half of
// items list --similar, find the opened item in the top 5 more often than search does today?
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'search',
    changes: ['any-word'],
    primary: 'Success@5',
    secondaries: ['RR@10', 'Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
