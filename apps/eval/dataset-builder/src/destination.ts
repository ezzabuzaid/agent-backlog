import { chmod, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { SQLiteDestination, warehouse } from '@eltjs/elt-sqlite';
import { open } from '@zukhruf/sqlite-open';

/**
 * The one SQLite file of every layer: bronze's copies (`raw_*`), silver
 * (`silver_*`) and gold (`gold_*`). Git-ignored and never backed up: the
 * `silver` target makes every layer again from the sources. Relative to the
 * working directory, which is the project folder in an Nx target.
 */
export const warehousePath = resolve('output/warehouse.sqlite');

/** The SQLite file at `path`, ready for elt to load or refresh into. */
export async function openDestination(
  path: string,
): Promise<SQLiteDestination> {
  // Every layer's rows come from private transcripts. mkdir sets the mode
  // only on a folder it creates, so an existing folder is closed too.
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await chmod(dirname(path), 0o700);
  {
    using database = open(path);
    warehouse.apply(database, { rows: 'keep' });
  }
  return new SQLiteDestination({ path });
}
