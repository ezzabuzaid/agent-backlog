import type { KeywordQuery, Metadata } from '@zukhruf/retrieval';
import {
  type SqliteHits,
  SqliteKeywordIndex,
  type SqliteMatch,
  type SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

import {
  type FtsExpression,
  ftsPhrases,
  queryTerms,
} from './title-weight-match.ts';

/**
 * OrMatch's FTS5 query plus, for two or more terms, the terms as one phrase
 * and as `NEAR(…, 10)`: the score sums over every phrase of the query, so a
 * passage that holds the terms in order or close together gains score, as
 * Elasticsearch's `match_phrase` boosts a `bool` `should`, and the OR keeps
 * every match. One term runs as OrMatch's query. Every phrase scores: the N
 * terms, the one phrase `"a" + "b"` and the N phrases of the NEAR group, so
 * `"a" OR "b" OR "a" + "b" OR NEAR("a" "b", 10)` is scored 5.
 */
export const phraseBoost: FtsExpression = (query) => {
  const phrases = ftsPhrases(queryTerms(query));
  if (phrases.length === 0) return 'none';
  const any = phrases.join(' OR ');
  return phrases.length < 2
    ? { match: any, scored: phrases.length }
    : {
        match: `${any} OR ${phrases.join(' + ')} OR NEAR(${phrases.join(' ')}, 10)`,
        scored: 2 * phrases.length + 1,
      };
};

/** The hits of `phraseBoost` over an FTS5 table of one column. */
export class PhraseBoostMatch<
  M extends Metadata = Metadata,
> implements SqliteMatch<M> {
  readonly index: SqliteKeywordIndex<M>;

  constructor(options: {
    readonly store: SqlitePassageStore<M>;
    /** The FTS5 table over the passages, in the store's database. */
    readonly table: string;
  }) {
    this.index = new SqliteKeywordIndex({
      store: options.store,
      table: options.table,
    });
  }

  hits(query: KeywordQuery): SqliteHits {
    return phraseBoost(query);
  }
}
