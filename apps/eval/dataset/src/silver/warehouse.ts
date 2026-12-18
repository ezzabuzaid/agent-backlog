import { fileURLToPath } from 'node:url';

import type { DerivedDataset } from '@eltjs/elt';
import type { SQLiteDestination, SQLiteTable, View } from '@eltjs/elt-sqlite';

// Git-ignored and never backed up: a build makes it again from bronze.
export const warehousePath = fileURLToPath(
  new URL('../../output/warehouse.sqlite', import.meta.url),
);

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
