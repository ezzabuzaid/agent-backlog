import { SQLiteDestination } from '@eltjs/elt-sqlite';

/**
 * The one SQLite file of every layer: bronze's copies (`raw_*`), silver
 * (`silver_*`) and gold (`gold_*`). Git-ignored and never backed up: the
 * `silver` target makes every layer again from the sources. Relative to the
 * working directory, which is the project folder in an Nx target.
 */
export const destination = new SQLiteDestination({
  path: 'output/warehouse.sqlite',
});
