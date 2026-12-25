import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { RollbackJournal, open } from '@zukhruf/sqlite-open';

import {
  BacklogRepository,
  SCHEMA_VERSION,
  getBacklogDatabasePath,
} from '../index.ts';

test('a store that refuses a newer schema leaves the file free for an owner that needs it alone', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-store-');
  const path = getBacklogDatabasePath(folder.path);
  {
    using newer = open(path);
    newer.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  }

  assert.throws(() => new BacklogRepository(folder.path), {
    name: 'Error',
    message: `Unsupported database schema ${SCHEMA_VERSION + 1}; this build expects schema ${SCHEMA_VERSION}.`,
  });

  // SQLite takes a file out of its write-ahead log only when no other
  // connection has the file open.
  using alone = open(path, { journal: new RollbackJournal(), timeout: 0 });
  assert.deepEqual(
    { ...alone.prepare('PRAGMA journal_mode').get() },
    { journal_mode: 'delete' },
  );
});
