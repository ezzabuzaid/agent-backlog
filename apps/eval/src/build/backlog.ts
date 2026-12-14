import { open } from '@zukhruf/sqlite-open';

/** A backlog item, with no source as ''. */
export type Item = {
  readonly id: number;
  readonly title: string;
  readonly description: string;
  readonly source: string;
};

/** A query of the backlog and the item that answers it. */
export type Pair = {
  readonly queryId: string;
  readonly query: string;
  readonly answer: number;
};

/** agent-backlog's database of every repo's items. */
export class Backlog {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  /** Every item, by id. */
  items(): Item[] {
    using database = open(this.#path, { readOnly: true });
    return database
      .prepare(
        `SELECT id, title, description, coalesce(source, '') AS source
         FROM backlog_items ORDER BY id`,
      )
      .all()
      .map((row) => ({
        id: Number(row.id),
        title: String(row.title),
        description: String(row.description),
        source: String(row.source),
      }));
  }
}
