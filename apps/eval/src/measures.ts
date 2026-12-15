import {
  HitRate,
  NormalizedDcg,
  RankedRecall,
  ReciprocalRank,
} from '@zukhruf/evals/ranking';

// The measures of every evaluation, each named as ir_measures names it: RR@10,
// Success@1, Success@5, Success@10, nDCG@10 and R@100. A comparison or a
// decision names a measure by that name, and any other name does not compile.
export const measures = [
  new ReciprocalRank({ k: 10 }),
  new HitRate({ k: 1 }),
  new HitRate({ k: 5 }),
  new HitRate({ k: 10 }),
  new NormalizedDcg({ k: 10 }),
  new RankedRecall({ k: 100 }),
] as const;
