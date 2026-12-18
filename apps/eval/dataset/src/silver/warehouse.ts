import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { DerivedDataset } from '@eltjs/elt';
import {
  SQLiteDestination,
  type SQLiteTable,
  type View,
  warehouse,
} from '@eltjs/elt-sqlite';
import { open } from '@zukhruf/sqlite-open';

// Git-ignored and never backed up: a build makes it again from bronze.
export const warehousePath = fileURLToPath(
  new URL('../../output/warehouse.sqlite', import.meta.url),
);

/** The file of silver and gold, ready for elt to refresh into. */
export async function openWarehouse(path: string): Promise<SQLiteDestination> {
  // Its rows come from private transcripts.
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  {
    using database = open(path);
    warehouse.apply(database, { rows: 'keep' });
  }
  return new SQLiteDestination({ path });
}

/**
 * The relation of a name, as dbt's `ref()` gives it. A dataset reads every
 * input through it, in its SQL too, so the layer test sees what it reads.
 */
export type Ref = (name: string) => SQLiteTable | View;

/** A derived dataset of the warehouse, made from the relations it reads. */
export type Declaration = (layer: {
  readonly ref: Ref;
  readonly into: SQLiteDestination;
}) => DerivedDataset<SQLiteTable>;
