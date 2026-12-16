/**
 * A test preloads this module, with `--import`, into a CLI under test, to see
 * when the CLI has read its schema version: it then writes an empty file,
 * named by the CLI's pid, into the folder of the SCHEMA_READS variable. Node
 * reports each SQL statement that ends on the `sqlite.db.query` channel, and
 * the first `PRAGMA user_version` of an owner is its migration's read, which
 * comes right before it takes the write lock. The file is written at once,
 * as the CLI's next statement can block its event loop.
 */
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const folder = process.env['SCHEMA_READS'];
if (folder === undefined) throw new Error('SCHEMA_READS names no folder.');

const onQuery = (message: unknown) => {
  if (
    typeof message !== 'object' ||
    message === null ||
    !('sql' in message) ||
    message.sql !== 'PRAGMA user_version'
  ) {
    return;
  }
  unsubscribe('sqlite.db.query', onQuery);
  writeFileSync(join(folder, String(process.pid)), '', { flag: 'wx' });
};
subscribe('sqlite.db.query', onQuery);
