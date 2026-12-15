import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-similar.ts';

// Does a keyword index with English stemming (porter) or with substring
// matching (trigram), in place of unicode61, find the opened item in the top 5
// more often than similar does today?
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'similar',
    changes: ['similar-porter', 'similar-trigram'],
    primary: 'S@5',
    secondaries: ['MRR@10', 'S@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
