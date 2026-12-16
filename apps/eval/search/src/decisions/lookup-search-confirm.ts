import type { Decision } from '@capricious/cli';

import evaluation from '../evaluations/lookup-search.ts';

// Holds test and fresh out (capricious ADR 0007): no evaluation runs or scores them, and
// no comparison compares them, while systems are picked on dev. No change is
// set, so no system runs on a held-out split. The rule is a placeholder, ADR
// 0020's standard form of #8214's non-inferiority margin. #8281 family 4
// (b8becfa) named mix-phrase-touched on the shown picks, and it also passes
// the combined screen on the graded pools of 2026-12-16 (4432e2f), by one lookup
// on each; the candidate change is picked again on both views when the
// confirmation starts; the change and the real rule go to Ezz before any
// confirm, and a confirm records the measures by the names they give
// themselves (zukhruf #8366).
// test was compared by the 2026-12-12 lookup-*-test-confirm comparisons
// (a8088d8) and fresh by #8214's confirm-8214-* (README, Decisions).
// #8567 measured BM25's k1 and b on dev (2026-12-16) and kept 1.2 and 0.75,
// so this confirmation holds no k1/b pick and no held-out split was spent on
// it.
export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test', 'fresh'],
    baseline: 'search',
    rule: {
      success: [],
      guardrails: [{ measure: 'Success@5', margin: { absolute: 0.03 } }],
      secondaries: ['RR@10', 'Success@10', 'nDCG@10'],
    },
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Decision<typeof evaluation>;
