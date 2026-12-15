import type { Decision } from '@capricious/cli';

import evaluation from '../evaluations/duplicate.ts';

// Holds fresh out (capricious ADR 0007): no evaluation runs or scores it, and
// no comparison compares them, while systems are picked on test. No change is
// set, so no system runs on a held-out split. The rule is a placeholder, ADR
// 0020's standard form of #8214's non-inferiority margin; #8281 family 4 sets
// the real rule and change before any confirm. No capricious confirm runs
// and no output/decisions record is committed until the capricious release
// that renames measures (zukhruf #8366) ships.
// #8214 already compared any-word-windows with similar on fresh (README,
// Decisions).
export default {
  evaluation,
  selection: 'test',
  confirm: {
    splits: ['fresh'],
    baseline: 'similar',
    rule: {
      success: [],
      guardrails: [{ measure: 'MRR@10', margin: { absolute: 0.05 } }],
      secondaries: ['S@10', 'nDCG@10'],
    },
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Decision<typeof evaluation>;
