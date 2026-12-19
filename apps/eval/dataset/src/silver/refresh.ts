import { type DerivedDataset, Pipeline } from '@eltjs/elt';
import { SQLiteSyncHistory, type SQLiteTable, View } from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';
import { open } from '@zukhruf/sqlite-open';
import { z } from 'zod';

import { openBronze } from '../bronze/bronze.ts';
import { openDestination } from '../destination.ts';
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

const count = z.object({ n: z.number() });
const status = z.object({
  computed: z.number(),
  empty: z.number(),
  failed: z.number(),
});

/**
 * Copies the transcripts under `root` and the backlog store at `backlogPath`
 * into bronze and refreshes every silver dataset from it into the warehouse,
 * as one elt run, and counts each dataset.
 */
export async function refreshSilver({
  root,
  backlogPath,
  bronzePath,
  warehousePath,
}: {
  root: string;
  backlogPath?: string;
  bronzePath: string;
  warehousePath: string;
}): Promise<SilverCount[]> {
  const bronze = await openBronze({
    root,
    path: bronzePath,
    backlog: backlogPath,
  });
  const into = await openDestination(warehousePath);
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
  await new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [bronze.connection, bronze.backlog],
    derived: [...declared.values()],
    admission: new SemaphoreSlim(1),
  }).run();

  using database = open(warehousePath, { readOnly: true });
  const rows = (relation: string) =>
    count.parse(
      database.prepare(`SELECT count(*) AS n FROM "${relation}"`).get(),
    ).n;
  return [...declared.values()].map((dataset): SilverCount => {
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
}
