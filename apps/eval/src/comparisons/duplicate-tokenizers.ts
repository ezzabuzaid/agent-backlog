import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/duplicate.ts';

// Does a keyword index with English stemming (porter) or with substring
// matching (trigram), in place of unicode61, rank the duplicate higher than
// similar does today?
export default {
  evaluation,
  split: 'test',
  design: {
    kind: 'many-to-one',
    baseline: 'similar',
    changes: ['similar-porter', 'similar-trigram'],
    primary: 'RR@10',
    secondaries: ['Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
