import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/lookup-search-fresh.ts';

// Pre-registered on #8214 (2026-12-14), before any fresh data was built: on
// search lookups any-word-windows is not worse than list --search when the
// lower end of the 95% interval of its S@5 minus search's is above -0.03.
export default {
  evaluation,
  design: {
    kind: 'many-to-one',
    baseline: 'search',
    changes: ['any-word-windows'],
    primary: 'S@5',
    secondaries: ['MRR@10', 'S@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
