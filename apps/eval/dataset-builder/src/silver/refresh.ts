import { type DerivedDataset, Pipeline } from '@eltjs/elt';
import { SQLiteSyncHistory, type SQLiteTable, View } from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';
import { open } from '@zukhruf/sqlite-open';
import { z } from 'zod';

import { openBronze } from '../bronze/bronze.ts';
import { silver } from './silver.ts';

/** How many inputs of a computed dataset its rule computed, found empty or failed on. */
export type StatusCounts = {
  readonly computed: number;
  readonly empty: number;
  readonly failed: number;
};

export type SilverCount =
  | { readonly kind: 'view'; readonly name: string; readonly rows: number }
  | {
      readonly kind: 'computed';
      readonly name: string;
      readonly rows: number;
      readonly status: StatusCounts;
    }
  | {
      readonly kind: 'table rule';
      readonly name: string;
      readonly rows: number;
      readonly parts: number;
      readonly status: StatusCounts;
    };

export type StreamCount = {
  readonly stream: string;
  readonly written: number;
  readonly deleted: number;
  readonly rows: number;
};

const count = z.object({ n: z.number() });
const status = z.object({
  computed: z.number(),
  empty: z.number(),
  failed: z.number(),
});

/**
 * Copies the transcripts under `root` and this machine's backlog store into
 * bronze and refreshes every silver dataset from it, in the one file at `path`,
 * as one elt run, and counts each copy and each dataset.
 */
export async function refreshSilver({
  root,
  path,
}: {
  root: string;
  path: string;
}): Promise<{
  readonly copies: readonly StreamCount[];
  readonly datasets: readonly SilverCount[];
}> {
  const bronze = await openBronze({ root, path });
  const into = bronze.destination;
  const declared = new Map<string, DerivedDataset<SQLiteTable>>();
  for (const declare of silver) {
    const dataset = declare({
      ref: (name) => {
        const table = bronze.tables.get(name);
        if (table !== undefined) return table;
        const earlier = declared.get(name);
        return earlier instanceof View ? earlier : into.table(name);
      },
      into,
    });
    declared.set(dataset.name, dataset);
  }
  const results = await new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [bronze.connection, bronze.backlog],
    derived: [...declared.values()],
    admission: new SemaphoreSlim(1),
  }).run();

  using database = open(path, { readOnly: true });
  const rows = (relation: string) =>
    count.parse(
      database.prepare(`SELECT count(*) AS n FROM "${relation}"`).get(),
    ).n;
  const copies = results.map(({ copy, count: written, deleted }) => ({
    stream: copy.from.name,
    written,
    deleted,
    rows: rows(copy.to.name),
  }));
  const datasets = [...declared.values()].map((dataset): SilverCount => {
    const { name } = dataset;
    if (dataset instanceof View)
      return { kind: 'view', name, rows: rows(name) };
    const counts = status.parse(
      database
        .prepare(
          'SELECT computed, empty, failed FROM derived_status WHERE dataset = ?',
        )
        .get(name),
    );
    // A ComputedDataset does not say whether its rule is a table rule, so its
    // parts view, which elt names <name>_parts, is looked up in the file.
    const parts = database
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'view' AND name = ?")
      .get(`${name}_parts`);
    return parts === undefined
      ? { kind: 'computed', name, rows: rows(name), status: counts }
      : {
          kind: 'table rule',
          name,
          rows: rows(name),
          parts: rows(`${name}_parts`),
          status: counts,
        };
  });
  return { copies, datasets };
}
