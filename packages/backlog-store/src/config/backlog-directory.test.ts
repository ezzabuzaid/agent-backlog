import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository, getBacklogDatabasePath } from '../index.ts';

test('getBacklogDatabasePath names the file BacklogRepository writes', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-store-');
  const store = new BacklogRepository(folder.path);
  try {
    store.registerRepository({
      name: 'text2sql',
      gitCommonDirectory: '/tmp/text2sql/.git',
    });
    store.create(
      { name: 'text2sql', gitCommonDirectory: '/tmp/text2sql/.git' },
      { title: 'Cache the schema', kind: 'feature', workType: 'business' },
    );
  } finally {
    store.close();
  }

  using database = open(getBacklogDatabasePath(folder.path), {
    readOnly: true,
  });
  const titles = database
    .prepare('SELECT title FROM backlog_items')
    .all()
    .map((row) => row.title);

  assert.deepEqual(titles, ['Cache the schema']);
});
