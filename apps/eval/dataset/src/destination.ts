import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import { SQLiteDestination, warehouse } from '@eltjs/elt-sqlite';
import { open } from '@zukhruf/sqlite-open';

/** A SQLite file of any layer, ready for elt to load or refresh into. */
export async function openDestination(
  path: string,
): Promise<SQLiteDestination> {
  // Every layer's rows come from private transcripts.
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  {
    using database = open(path);
    warehouse.apply(database, { rows: 'keep' });
  }
  return new SQLiteDestination({ path });
}
