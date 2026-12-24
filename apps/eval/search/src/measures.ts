import {
  HitRate,
  NormalizedDcg,
  RankedRecall,
  ReciprocalRank,
} from '@zukhruf/evals/ranking';

// Each measure is named as ir_measures names it. A comparison or a decision
// names a measure by that name, and any other name does not compile.

// The duplicates: a pair is the same work or it is not.
export const pairMeasures = [
  new ReciprocalRank({ k: 10 }),
  new HitRate({ k: 1 }),
  new HitRate({ k: 5 }),
  new HitRate({ k: 10 }),
  new NormalizedDcg({ k: 10 }),
  new RankedRecall({ k: 100 }),
] as const;

// The lookups: a judge grades 0 to 3, and 2 or more is relevant, TREC DL's
// level for UMBRELA's grades. nDCG weighs each grade.
export const gradedMeasures = [
  new ReciprocalRank({ k: 10, relevanceLevel: 2 }),
  new HitRate({ k: 1, relevanceLevel: 2 }),
  new HitRate({ k: 5, relevanceLevel: 2 }),
  new HitRate({ k: 10, relevanceLevel: 2 }),
  new NormalizedDcg({ k: 10 }),
  new RankedRecall({ k: 100, relevanceLevel: 2 }),
] as const;
