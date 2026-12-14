import type { Evaluation } from '@capricious/cli';
import { Recall } from '@zukhruf/evals';
import {
  HitRate,
  NormalizedDcg,
  RankedMatches,
  ReciprocalRank,
} from '@zukhruf/evals/ranking';

import duplicate from '../collections/duplicate-synthetic.ts';
import umbrela from '../judges/umbrela-haiku.ts';
import anyWordPorter from '../systems/any-word-porter.ts';
import anyWordTrigram from '../systems/any-word-trigram.ts';
import anyWordWindowsPorter from '../systems/any-word-windows-porter.ts';
import anyWordWindowsTrigram from '../systems/any-word-windows-trigram.ts';
import anyWordWindows from '../systems/any-word-windows.ts';
import anyWord from '../systems/any-word.ts';
import merged from '../systems/merged.ts';
import searchPorter from '../systems/search-porter.ts';
import searchTrigram from '../systems/search-trigram.ts';
import searchWindowsPorter from '../systems/search-windows-porter.ts';
import searchWindowsTrigram from '../systems/search-windows-trigram.ts';
import searchWindows from '../systems/search-windows.ts';
import search from '../systems/search.ts';
import similarPorter from '../systems/similar-porter.ts';
import similarTrigram from '../systems/similar-trigram.ts';
import similarWindow100Porter from '../systems/similar-window-100-porter.ts';
import similarWindow100Trigram from '../systems/similar-window-100-trigram.ts';
import similarWindow100WindowsPorter from '../systems/similar-window-100-windows-porter.ts';
import similarWindow100WindowsTrigram from '../systems/similar-window-100-windows-trigram.ts';
import similarWindow100Windows from '../systems/similar-window-100-windows.ts';
import similarWindow100 from '../systems/similar-window-100.ts';
import similarWindowsPorter from '../systems/similar-windows-porter.ts';
import similarWindowsTrigram from '../systems/similar-windows-trigram.ts';
import similarWindows from '../systems/similar-windows.ts';
import similar from '../systems/similar.ts';

// #8214's synthetic duplicate titles, kept only when build/gate-8214.ts finds
// that they rank these 25 systems as the real duplicates do. The two rerank
// systems are left out: they call a host that is not ZDR (#8231).
//
// Runs read 100 deep and the measures cut at 10, as TREC and BEIR run deep and
// score at k: R@100 shows what a reranker could still find. similar ranks 10
// deep, as the CLI does, so its R@100 is its R@10.
export default {
  collection: duplicate,
  systems: {
    search,
    similar,
    merged,
    'similar-window-100': similarWindow100,
    'any-word': anyWord,
    'similar-porter': similarPorter,
    'similar-trigram': similarTrigram,
    'search-porter': searchPorter,
    'search-trigram': searchTrigram,
    'search-windows': searchWindows,
    'search-windows-porter': searchWindowsPorter,
    'search-windows-trigram': searchWindowsTrigram,
    'any-word-porter': anyWordPorter,
    'any-word-trigram': anyWordTrigram,
    'any-word-windows': anyWordWindows,
    'any-word-windows-porter': anyWordWindowsPorter,
    'any-word-windows-trigram': anyWordWindowsTrigram,
    'similar-windows': similarWindows,
    'similar-windows-porter': similarWindowsPorter,
    'similar-windows-trigram': similarWindowsTrigram,
    'similar-window-100-porter': similarWindow100Porter,
    'similar-window-100-trigram': similarWindow100Trigram,
    'similar-window-100-windows': similarWindow100Windows,
    'similar-window-100-windows-porter': similarWindow100WindowsPorter,
    'similar-window-100-windows-trigram': similarWindow100WindowsTrigram,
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
