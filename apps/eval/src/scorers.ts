// The eval's own choice of ranking scores, composed from @zukhruf/evals: a
// benchmark keeps its own composition of scorers (evals README, mteb #7536).
import { Recall, SampleAveraged, type Scorer } from '@zukhruf/evals';
import { AssertionModule, ScorerAssertion } from '@zukhruf/evals/promptfoo';
import {
  NormalizedDcg,
  QrelsVarsCase,
  RankedMatches,
  type Ranking,
  RankingComparer,
  ReciprocalRank,
} from '@zukhruf/evals/ranking';

const ranking = {
  weight: 1,
  threshold: 0,
  comparer: new RankingComparer(),
  cases: new QrelsVarsCase(),
};

// The mean of the scores of the queries; a query with no relevant document
// scores 0.
const mean = (scorer: Scorer<Ranking>) =>
  new ScorerAssertion(new SampleAveraged(scorer, { whenEmpty: 0 }), ranking);

// MTEB's score keys of one query, in the order of MTEB's score dict.
const assertions = {
  ndcg_at_10: mean(new NormalizedDcg({ k: 10 })),
  recall_at_1: mean(new Recall(new RankedMatches({ k: 1 }))),
  recall_at_5: mean(new Recall(new RankedMatches({ k: 5 }))),
  recall_at_10: mean(new Recall(new RankedMatches({ k: 10 }))),
  mrr_at_10: mean(new ReciprocalRank({ k: 10 })),
};

// The promptfoo assertions of the eval's retrieval scores. A promptfoo
// config's defaultTest.assert takes scorers.assert(...retrievalScoreNames).
export const scorers = new AssertionModule(import.meta.url, assertions);

export type RetrievalScoreName = keyof typeof assertions;

export const retrievalScoreNames: readonly RetrievalScoreName[] = Object.keys(
  assertions,
).filter((name): name is RetrievalScoreName => Object.hasOwn(assertions, name));

export default scorers.functions;
