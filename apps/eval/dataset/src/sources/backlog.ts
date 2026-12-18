import { homedir } from 'node:os';
import { join } from 'node:path';

import { open } from '@zukhruf/sqlite-open';

export type Item = {
  readonly id: number;
  readonly title: string;
  readonly description: string;
  readonly source: string;
};

export type Pair = {
  readonly queryId: string;
  readonly query: string;
  readonly answer: number;
};

export class Backlog {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  static local(): Backlog {
    return new Backlog(join(homedir(), '.agent-backlog', 'backlog.sqlite'));
  }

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

  itemHistory(): {
    readonly items: ReadonlyMap<number, ItemHistory>;
    readonly firstEvent: number | null;
  } {
    using database = open(this.#path, { readOnly: true });
    const events = Map.groupBy(
      database
        .prepare(
          `SELECT item_id, session, at_ms FROM item_events ORDER BY at_ms, rowid`,
        )
        .all()
        .map((row) => ({
          item: Number(row.item_id),
          session: String(row.session),
          at_ms: Number(row.at_ms),
        })),
      ({ item }) => item,
    );
    const items = new Map(
      database
        .prepare('SELECT id, created_at_ms FROM backlog_items ORDER BY id')
        .all()
        .map((row): [number, ItemHistory] => [
          Number(row.id),
          {
            createdAtMs: Number(row.created_at_ms),
            events: (events.get(Number(row.id)) ?? []).map(
              ({ session, at_ms }) => ({ session, at_ms }),
            ),
          },
        ]),
    );
    const first = database
      .prepare('SELECT min(at_ms) AS first FROM item_events')
      .get()?.['first'];
    return {
      items,
      firstEvent: first === null || first === undefined ? null : Number(first),
    };
  }

  doneIds(): ReadonlySet<string> {
    using database = open(this.#path, { readOnly: true });
    return new Set(
      database
        .prepare(`SELECT id FROM backlog_items WHERE status = 'done'`)
        .all()
        .map((row) => String(row.id)),
    );
  }
}

export type ItemHistory = {
  readonly createdAtMs: number;
  readonly events: readonly {
    readonly session: string;
    readonly at_ms: number;
  }[];
};
