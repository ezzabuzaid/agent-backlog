import type { Evaluation } from '@capricious/cli';

import duplicate from '../collections/duplicate.ts';
import umbrela from '../judges/umbrela-haiku.ts';
import { measures } from '../measures.ts';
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
  measures,
} satisfies Evaluation;
