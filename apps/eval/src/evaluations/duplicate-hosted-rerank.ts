import type { Evaluation } from '@capricious/cli';
import { Recall } from '@zukhruf/evals';
import {
  HitRate,
  NormalizedDcg,
  RankedMatches,
  ReciprocalRank,
} from '@zukhruf/evals/ranking';

import duplicate from '../collections/duplicate.ts';
import umbrela from '../judges/umbrela-haiku.ts';
import similarRerankedBacklog from '../systems/similar-reranked-backlog.ts';
import similarReranked from '../systems/similar-reranked.ts';
import similar from '../systems/similar.ts';

// The hosted rerankers send each query and its top 100 items to an OpenRouter
// host that is not zero data retention (#8231), and a pair the cache lacks is a
// paid call. They live apart from duplicate.ts so that no decision on that
// evaluation can choose one as its change: a confirmation would send the held-out
// split's private text out. The held-out split of decisions/duplicate-confirm.ts
// keeps this evaluation off it too. similar is the baseline they rerank.
export default {
  collection: duplicate,
  systems: {
    similar,
    'similar-reranked': similarReranked,
    'similar-reranked-backlog': similarRerankedBacklog,
  },
  depth: 100,
  pool: { depth: 10 },
  judge: umbrela,
  measures: {
    'MRR@10': new ReciprocalRank({ k: 10 }),
    'S@1': new HitRate({ k: 1 }),
    'S@5': new HitRate({ k: 5 }),
    'S@10': new HitRate({ k: 10 }),
    'nDCG@10': new NormalizedDcg({ k: 10 }),
    'R@100': new Recall(new RankedMatches({ k: 100 })),
  },
} satisfies Evaluation;
