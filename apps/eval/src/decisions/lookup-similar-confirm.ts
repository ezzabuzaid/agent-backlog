import type { Decision } from '@capricious/cli';

import evaluation from '../evaluations/lookup-similar.ts';

// Holds test and fresh out (capricious ADR 0007): no evaluation runs or scores them, and
// no comparison compares them, while systems are picked on dev. No change is
// set, so no system runs on a held-out split. The rule is a placeholder, ADR
// 0020's standard form of #8214's non-inferiority margin. #8281's screens
// name no candidate here (their rules read lookup-search only); a change and
// the real rule go to Ezz before any confirm, and a confirm records the
// measures by the names they give themselves (zukhruf #8366).
// test was compared by the 2026-12-12 lookup-*-test-confirm comparisons
// (a8088d8) and fresh by #8214's confirm-8214-* (README, Decisions).
// This one confirmation also holds #8567's choice of BM25's k1 and b for
// any-word, the words half of similar, so each held-out split is spent once
// (Ezz, 2026-12-16): on dev the any-word-k1-*-b-* system of the best nDCG@10
// is picked, and any-word's own 1.2/0.75 is kept unless that system beats
// it. The change is the one system that carries every pick.
export default {
  evaluation,
  selection: 'dev',
  confirm: {
    splits: ['test', 'fresh'],
    baseline: 'similar',
    rule: {
      success: [],
      guardrails: [{ measure: 'Success@5', margin: { absolute: 0.05 } }],
      secondaries: ['RR@10', 'Success@10', 'nDCG@10'],
    },
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Decision<typeof evaluation>;
