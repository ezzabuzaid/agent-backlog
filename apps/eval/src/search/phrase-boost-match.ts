import type { KeywordQuery, Metadata } from '@zukhruf/retrieval';
import {
  type SqliteHits,
  SqliteKeywordIndex,
  type SqliteMatch,
  type SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';
import { quoteIdentifier } from '@zukhruf/sql/sqlite';

import {
  type FtsExpression,
  ftsPhrases,
  queryTerms,
} from './title-weight-match.ts';

/**
 * OrMatch's FTS5 query plus, for two or more terms, the terms as one phrase
 * and as `NEAR(…, 10)`: FTS5's bm25 sums over every phrase of the query, so a
 * passage that holds the terms in order or close together gains score, as
 * Elasticsearch's `match_phrase` boosts a `bool` `should`, and the OR keeps
 * every match. One term runs as OrMatch's query.
 */
export const phraseBoost: FtsExpression = (query) => {
  const phrases = ftsPhrases(queryTerms(query));
  const any = phrases.join(' OR ');
  return phrases.length < 2
    ? any
    : `${any} OR ${phrases.join(' + ')} OR NEAR(${phrases.join(' ')}, 10)`;
};

/** The hits of `phraseBoost` over an FTS5 table of one column, by its bm25. */
export class PhraseBoostMatch<
  M extends Metadata = Metadata,
> implements SqliteMatch<M> {
  readonly index: SqliteKeywordIndex<M>;
  readonly #table: string;

  constructor(options: {
    readonly store: SqlitePassageStore<M>;
    /** The FTS5 table over the passages, in the store's database. */
    readonly table: string;
  }) {
    this.index = new SqliteKeywordIndex({
      store: options.store,
      table: options.table,
    });
    this.#table = quoteIdentifier(options.table);
  }

  hits(query: KeywordQuery): SqliteHits {
    const match = phraseBoost(query);
    if (match === '') return 'none';
    const table = this.#table;
    return {
      sql: `SELECT ${table}.rowid AS "rowid", -bm25(${table}) AS "score" FROM ${table} WHERE ${table} MATCH ?`,
      parameters: [match],
    };
  }
}
