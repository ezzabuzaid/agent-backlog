import type { Comparison } from '@capricious/cli';

import evaluation from '../evaluations/duplicate-hosted-rerank.ts';

// Does Voyage rerank-3-lite over the top 100 rank the duplicate higher than
// `similar` does, with the query as it is and with the backlog task before it?
// On the Mac mini, Qwen3-Reranker-0.6B with the backlog task reached MRR@10
// 0.549 against 0.514 of a `similar` that embedded with Qwen3-Embedding-0.6B
// (df59c39, #8038).
export default {
  evaluation,
  split: 'dev',
  design: {
    kind: 'many-to-one',
    baseline: 'similar',
    changes: ['similar-reranked', 'similar-reranked-backlog'],
    primary: 'RR@10',
    secondaries: ['Success@10', 'nDCG@10'],
  },
  test: { resamples: 10_000, seed: 42 },
} satisfies Comparison<typeof evaluation>;
