import type { Decision } from '@capricious/cli';

import evaluation from '../evaluations/duplicate.ts';

// Holds test out (capricious ADR 0007): no evaluation runs or scores it, and
// no comparison compares it, while systems are picked on dev. No change is
// set, so no system runs on the held-out split. The rule is a placeholder in
// the form of a non-inferiority margin (evals ADR 0020): a change and the real
// rule go to Ezz before any confirm.
export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test'],
    baseline: 'similar',
    rule: {
      success: [],
      guardrails: [{ measure: 'RR@10', margin: { absolute: 0.05 } }],
      secondaries: ['Success@10', 'nDCG@10'],
    },
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Decision<typeof evaluation>;
