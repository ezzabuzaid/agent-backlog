import type { Evaluation } from '@capricious/cli';

import lookup from '../collections/lookup-similar.ts';
import umbrela from '../judges/umbrela-haiku.ts';
import { measures } from '../measures.ts';
import { type LookupQuery, byText } from '../search/lookup-query.ts';
import anyWordPorter from '../systems/any-word-porter.ts';
import anyWordTrigram from '../systems/any-word-trigram.ts';
import anyWordWindowsPorter from '../systems/any-word-windows-porter.ts';
import anyWordWindowsTrigram from '../systems/any-word-windows-trigram.ts';
import anyWordWindows from '../systems/any-word-windows.ts';
import anyWord from '../systems/any-word.ts';
import { anyWordGrid } from '../systems/bm25-grid.ts';
import commonTerms001 from '../systems/common-terms-0.01.ts';
import commonTerms005 from '../systems/common-terms-0.05.ts';
import merged from '../systems/merged.ts';
import mixAll from '../systems/mix-all.ts';
import mixPhraseTouched from '../systems/mix-phrase-touched.ts';
import mixTitlePhrase from '../systems/mix-title-phrase.ts';
import mixTitleTouched from '../systems/mix-title-touched.ts';
import phraseBoost from '../systems/phrase-boost.ts';
import recency7d from '../systems/recency-7d.ts';
import recency30d from '../systems/recency-30d.ts';
import recency90d from '../systems/recency-90d.ts';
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
import titleWeight1 from '../systems/title-weight-1.ts';
import titleWeight2 from '../systems/title-weight-2.ts';
import titleWeight3 from '../systems/title-weight-3.ts';
import titleWeight5 from '../systems/title-weight-5.ts';
import titleWeight10 from '../systems/title-weight-10.ts';
import touched05 from '../systems/touched-0.5.ts';
import touched1 from '../systems/touched-1.ts';
import touched2 from '../systems/touched-2.ts';
import touchedTiebreak from '../systems/touched-tiebreak.ts';

// The lookups that ran list --similar. The systems run and are compared on dev
// only: decisions/lookup-similar-confirm.ts holds test and fresh out, so no system
// of this evaluation runs there.
//
// Runs read 100 deep and the measures cut at 10, as TREC and BEIR run deep and
// score at k: R@100 shows what a reranker could still find. similar ranks 10
// deep, as the CLI does, so its R@100 is its R@10.
//
// The text systems answer by the lookup's text alone (byText). The signal
// systems re-rank any-word-windows' top 100 by one signal of each item, taken
// as of the lookup's time (#8281 screen 2). The mix systems combine the
// screens' winners (#8281 family 4). The any-word-k1-*-b-* systems are
// any-word with BM25's k1 and b set (#8567, systems/bm25-grid.ts).
export default {
  collection: lookup,
  systems: {
    search: byText(search),
    similar: byText(similar),
    merged: byText(merged),
    'similar-window-100': byText(similarWindow100),
    'any-word': byText(anyWord),
    'similar-porter': byText(similarPorter),
    'similar-trigram': byText(similarTrigram),
    'search-porter': byText(searchPorter),
    'search-trigram': byText(searchTrigram),
    'search-windows': byText(searchWindows),
    'search-windows-porter': byText(searchWindowsPorter),
    'search-windows-trigram': byText(searchWindowsTrigram),
    'any-word-porter': byText(anyWordPorter),
    'any-word-trigram': byText(anyWordTrigram),
    'any-word-windows': byText(anyWordWindows),
    'any-word-windows-porter': byText(anyWordWindowsPorter),
    'any-word-windows-trigram': byText(anyWordWindowsTrigram),
    'similar-windows': byText(similarWindows),
    'similar-windows-porter': byText(similarWindowsPorter),
    'similar-windows-trigram': byText(similarWindowsTrigram),
    'similar-window-100-porter': byText(similarWindow100Porter),
    'similar-window-100-trigram': byText(similarWindow100Trigram),
    'similar-window-100-windows': byText(similarWindow100Windows),
    'similar-window-100-windows-porter': byText(similarWindow100WindowsPorter),
    'similar-window-100-windows-trigram': byText(
      similarWindow100WindowsTrigram,
    ),
    'common-terms-0.01': byText(commonTerms001),
    'common-terms-0.05': byText(commonTerms005),
    'phrase-boost': byText(phraseBoost),
    'title-weight-1': byText(titleWeight1),
    'title-weight-2': byText(titleWeight2),
    'title-weight-3': byText(titleWeight3),
    'title-weight-5': byText(titleWeight5),
    'title-weight-10': byText(titleWeight10),
    'touched-tiebreak': touchedTiebreak,
    'touched-0.5': touched05,
    'touched-1': touched1,
    'touched-2': touched2,
    'recency-7d': recency7d,
    'recency-30d': recency30d,
    'recency-90d': recency90d,
    'mix-title-phrase': byText(mixTitlePhrase),
    'mix-title-touched': mixTitleTouched,
    'mix-phrase-touched': mixPhraseTouched,
    'mix-all': mixAll,
    ...anyWordGrid(byText),
  },
  depth: 100,
  pool: { depth: 10 },
  judge: umbrela,
  measures,
} satisfies Evaluation<LookupQuery>;
