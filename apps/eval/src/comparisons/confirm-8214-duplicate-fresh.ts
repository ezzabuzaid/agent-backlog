import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/duplicate-fresh.ts';

// Pre-registered on #8214 (2026-12-14), before any fresh or synthetic data was
// built: on duplicates any-word-windows is not worse than list --similar when
// the lower end of the 95% interval of its MRR@10 minus similar's is above
// -0.05. These fresh real duplicates are reported beside
// the synthetic ones, and judge the job when build/gate-8214.ts fails them.
export default {
  evaluation,
  design: {
    kind: 'many-to-one',
    baseline: 'similar',
    changes: ['any-word-windows'],
    primary: 'MRR@10',
    secondaries: ['S@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
