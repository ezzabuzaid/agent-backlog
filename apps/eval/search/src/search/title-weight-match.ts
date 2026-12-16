import type { KeywordQuery, Metadata } from '@zukhruf/retrieval';
import {
  type SqliteHits,
  SqliteKeywordIndex,
  type SqliteMatch,
  type SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

/**
 * The hits of an FTS5 query `expression` over a table of two columns, title
 * and body, whose score counts each title hit `titleWeight` times (FTS5's
 * column weights, ADR 0035 of `@zukhruf/retrieval`): with `anyWord`,
 * `OrMatch` of `@zukhruf/retrieval/sqlite` over the two columns. The match
 * takes the store and the table, not a keyword index, since the package
 * keeps the table of an index to itself.
 */
export class TitleWeightMatch<
  M extends Metadata = Metadata,
> implements SqliteMatch<M> {
  readonly index: SqliteKeywordIndex<M>;
  readonly #titleWeight: number;
  readonly #expression: FtsExpression;

  constructor(options: {
    readonly store: SqlitePassageStore<M>;
    /** The FTS5 table of the columns title and body, in the store's database. */
    readonly table: string;
    readonly titleWeight: number;
    readonly expression: FtsExpression;
  }) {
    this.index = new SqliteKeywordIndex({
      store: options.store,
      table: options.table,
    });
    this.#titleWeight = options.titleWeight;
    this.#expression = options.expression;
  }

  hits(query: KeywordQuery): SqliteHits {
    const hits = this.#expression(query);
    if (hits === 'none') return 'none';
    return { ...hits, weights: [this.#titleWeight, 1] };
  }
}

/**
 * Each term as an FTS5 phrase, with a `"` in it doubled, so no term of the
 * query is FTS5 syntax, as OrMatch quotes them.
 */
export const ftsPhrases = (terms: readonly string[]) =>
  terms.map((term) => `"${term.replaceAll('"', '""')}"`);

/** What FTS5 matches, each one phrase: a keyword whole, or each white-space word of a text, as OrMatch reads a query. */
export const queryTerms = (query: KeywordQuery): readonly string[] =>
  query.kind === 'keywords'
    ? query.keywords
    : query.text.split(/\s+/).filter((word) => word !== '');

/** The FTS5 query of a keyword query and the count of its phrases that score; a query of no terms finds nothing. */
export type FtsExpression = (query: KeywordQuery) => SqliteHits;

/** OrMatch's FTS5 query: each term as a phrase, joined by `OR`, every phrase scored. */
export const anyWord: FtsExpression = (query) => {
  const phrases = ftsPhrases(queryTerms(query));
  return phrases.length === 0
    ? 'none'
    : { match: phrases.join(' OR '), scored: phrases.length };
};
