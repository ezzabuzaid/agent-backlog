import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-search.ts';

// Does a keyword index with English stemming (porter) or with substring
// matching (trigram), in place of unicode61, find the opened item in the top 5
// more often than search does today?
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'search',
    changes: ['search-porter', 'search-trigram'],
    primary: 'Success@5',
    secondaries: ['RR@10', 'Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
