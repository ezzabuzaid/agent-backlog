import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/duplicate.ts';

// Does fusing the unicode61, porter and trigram keyword indexes rank the
// duplicate higher than any-word-windows, which is unicode61 alone, does?
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'any-word-windows',
    changes: ['any-word-windows-tokenizers'],
    primary: 'RR@10',
    secondaries: ['Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
