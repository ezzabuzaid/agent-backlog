import type { Evaluation } from '@capricious/cli';

import lookup from '../collections/lookup-similar.ts';
import umbrela from '../judges/umbrela-haiku.ts';
import { gradedMeasures } from '../measures.ts';
import anyWordPorter from '../systems/any-word-porter.ts';
import anyWordTrigram from '../systems/any-word-trigram.ts';
import { anyWordWindowsGrid } from '../systems/any-word-windows-bm25-grid.ts';
import anyWordWindowsMeaningReranked from '../systems/any-word-windows-meaning-reranked.ts';
import anyWordWindowsPorter from '../systems/any-word-windows-porter.ts';
import anyWordWindowsSum from '../systems/any-word-windows-sum.ts';
import anyWordWindowsTokenizers from '../systems/any-word-windows-tokenizers.ts';
import anyWordWindowsTrigram from '../systems/any-word-windows-trigram.ts';
import anyWordWindows from '../systems/any-word-windows.ts';
import anyWord from '../systems/any-word.ts';
import { anyWordGrid } from '../systems/bm25-grid.ts';
import commonTerms001 from '../systems/common-terms-0.01.ts';
import commonTerms005 from '../systems/common-terms-0.05.ts';
import everyWordFirstWindowsWeight2 from '../systems/every-word-first-windows-weight-2.ts';
import everyWordFirstWindows from '../systems/every-word-first-windows.ts';
import meaningTitlePhrase from '../systems/meaning-title-phrase.ts';
import meaningWindows from '../systems/meaning-windows.ts';
import meaning from '../systems/meaning.ts';
import merged from '../systems/merged.ts';
import mixTitlePhrase from '../systems/mix-title-phrase.ts';
import phraseBoost from '../systems/phrase-boost.ts';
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
import similarWindow100WindowsDistributionBased from '../systems/similar-window-100-windows-distribution-based.ts';
import similarWindow100WindowsMeaningWeight05 from '../systems/similar-window-100-windows-meaning-weight-0.5.ts';
import similarWindow100WindowsMeaningWeight2 from '../systems/similar-window-100-windows-meaning-weight-2.ts';
import similarWindow100WindowsMinMax from '../systems/similar-window-100-windows-min-max.ts';
import similarWindow100WindowsPorter from '../systems/similar-window-100-windows-porter.ts';
import similarWindow100WindowsTrigram from '../systems/similar-window-100-windows-trigram.ts';
import similarWindow100Windows from '../systems/similar-window-100-windows.ts';
import similarWindow100 from '../systems/similar-window-100.ts';
import similarWindowsPorter from '../systems/similar-windows-porter.ts';
import similarWindowsTrigram from '../systems/similar-windows-trigram.ts';
import similarWindows from '../systems/similar-windows.ts';
import similar from '../systems/similar.ts';
import titleWeight1 from '../systems/title-weight-1.ts';
import titleWeight2 from '../systems/title-weight-2.ts';
import titleWeight3 from '../systems/title-weight-3.ts';
import titleWeight5 from '../systems/title-weight-5.ts';
import titleWeight10 from '../systems/title-weight-10.ts';

// The lookups that ran list --similar. The systems run and are compared on dev
// only: decisions/lookup-similar-confirm.ts holds test out, so no system
// of this evaluation runs there.
//
// Runs read 100 deep and the measures cut at 10, as TREC and BEIR run deep and
// score at k: R@100 shows what a reranker could still find. similar ranks 10
// deep, as the CLI does, so its R@100 is its R@10.
//
// The any-word-k1-*-b-* systems are any-word with BM25's k1 and b set
// (systems/bm25-grid.ts), and the any-word-windows-k1-*-b-* systems are
// any-word-windows with them set (systems/any-word-windows-bm25-grid.ts).
export default {
  collection: lookup,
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
    'common-terms-0.01': commonTerms001,
    'common-terms-0.05': commonTerms005,
    'phrase-boost': phraseBoost,
    'title-weight-1': titleWeight1,
    'title-weight-2': titleWeight2,
    'title-weight-3': titleWeight3,
    'title-weight-5': titleWeight5,
    'title-weight-10': titleWeight10,
    'mix-title-phrase': mixTitlePhrase,
    'every-word-first-windows': everyWordFirstWindows,
    'every-word-first-windows-weight-2': everyWordFirstWindowsWeight2,
    'any-word-windows-tokenizers': anyWordWindowsTokenizers,
    'any-word-windows-sum': anyWordWindowsSum,
    meaning,
    'meaning-windows': meaningWindows,
    'similar-window-100-windows-min-max': similarWindow100WindowsMinMax,
    'similar-window-100-windows-distribution-based':
      similarWindow100WindowsDistributionBased,
    'meaning-title-phrase': meaningTitlePhrase,
    'similar-window-100-windows-meaning-weight-0.5':
      similarWindow100WindowsMeaningWeight05,
    'similar-window-100-windows-meaning-weight-2':
      similarWindow100WindowsMeaningWeight2,
    'any-word-windows-meaning-reranked': anyWordWindowsMeaningReranked,
    ...anyWordGrid,
    ...anyWordWindowsGrid,
  },
  depth: 100,
  pool: { depth: 10 },
  judge: umbrela,
  measures: gradedMeasures,
} satisfies Evaluation;
