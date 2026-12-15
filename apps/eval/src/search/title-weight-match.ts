import type { KeywordQuery, Metadata } from '@zukhruf/retrieval';
import {
  type SqliteHits,
  SqliteKeywordIndex,
  type SqliteMatch,
  type SqlitePassageStore,
} from '@zukhruf/retrieval/sqlite';

/**
 * The hits of an FTS5 query `expression` over a table of two columns, title
 * and body, whose bm25 multiplies each title hit by `titleWeight` (FTS5's
 * column weights): with `anyWord`, `OrMatch` of `@zukhruf/retrieval/sqlite`
 * over the two columns. A copy of OrMatch's SQL (docs/copied-code.md C10),
 * deleted when zukhruf #8401 ships column weights. The match takes the store
 * and the table, not a keyword index, since the package keeps the table of
 * an index to itself.
 */
export class TitleWeightMatch<
  M extends Metadata = Metadata,
> implements SqliteMatch<M> {
  readonly index: SqliteKeywordIndex<M>;
  readonly #table: string;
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
    this.#table = identifier(options.table);
    this.#titleWeight = options.titleWeight;
    this.#expression = options.expression;
  }

  hits(query: KeywordQuery): SqliteHits {
    const match = this.#expression(query);
    if (match === '') return 'none';
    const table = this.#table;
    return {
      sql: `SELECT ${table}.rowid AS "rowid", -bm25(${table}, ?, 1.0) AS "score" FROM ${table} WHERE ${table} MATCH ?`,
      parameters: [this.#titleWeight, match],
    };
  }
}

/** A table name as one SQLite identifier, its `"` doubled, as the package quotes one. */
export const identifier = (name: string) => `"${name.replaceAll('"', '""')}"`;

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

/** The FTS5 query of a keyword query; an empty one finds nothing. */
export type FtsExpression = (query: KeywordQuery) => string;

/** OrMatch's FTS5 query: each term as a phrase, joined by `OR`. */
export const anyWord: FtsExpression = (query) =>
  ftsPhrases(queryTerms(query)).join(' OR ');
