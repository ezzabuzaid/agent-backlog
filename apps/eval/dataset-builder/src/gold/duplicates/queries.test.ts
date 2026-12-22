import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { runRefreshOnItems } from '../../testing/run-refresh-on-items.ts';

const items = [
  { title: 'Search the backlog', description: 'Duplicate of #3' },
  { title: 'Look up an item', description: 'by title' },
  { title: 'Find an item by its title', description: 'folded into #4' },
  { title: 'Rank the backlog', description: 'by score' },
  { title: 'Find an item', description: 'duplicate of #2' },
  { title: 'Order the results', description: 'folded into #7' },
  { title: 'Sort the results', description: 'by score' },
  { title: 'Names a removed item', description: 'duplicate of #9' },
  { title: 'Removed', description: 'by title' },
];

test('an item that asks is kept when one of its pairs counts, else it has the reason', async () => {
  await using folder = await new TemporaryFiles().directory('gold-');

  await runRefreshOnItems(folder.path, items, [9]);

  using database = open(join(folder.path, 'output/warehouse.sqlite'), {
    readOnly: true,
  });
  assert.deepEqual(
    database
      .prepare(
        'SELECT _id, text, kept, reason FROM gold_duplicates_queries ORDER BY _id',
      )
      .all()
      .map((row) => ({ ...row })),
    [
      { _id: '3', text: 'Find an item by its title', kept: 1, reason: null },
      { _id: '5', text: 'Find an item', kept: 1, reason: null },
      {
        _id: '6',
        text: 'Order the results',
        kept: 0,
        reason: 'answer_not_earlier',
      },
      {
        _id: '8',
        text: 'Names a removed item',
        kept: 0,
        reason: 'answer_missing',
      },
    ],
  );
});

test('a query is dated by when its item was filed, to the millisecond', async () => {
  await using folder = await new TemporaryFiles().directory('gold-');

  await runRefreshOnItems(folder.path, items);

  using database = open(join(folder.path, 'output/warehouse.sqlite'), {
    readOnly: true,
  });
  const filed = database
    .prepare('SELECT created_at_ms FROM backlog_items WHERE id = 5')
    .get();
  const query = database
    .prepare("SELECT at FROM gold_duplicates_queries WHERE _id = '5'")
    .get();
  assert.equal(
    query?.['at'],
    new Date(Number(filed?.['created_at_ms'])).toISOString(),
  );
});

test('each kept pair is one judgment, and no other pair is', async () => {
  await using folder = await new TemporaryFiles().directory('gold-');

  await runRefreshOnItems(folder.path, items, [9]);

  using database = open(join(folder.path, 'output/warehouse.sqlite'), {
    readOnly: true,
  });
  assert.deepEqual(
    database
      .prepare('SELECT * FROM gold_duplicates_qrels ORDER BY "query-id"')
      .all()
      .map((row) => ({ ...row })),
    [
      { 'query-id': '3', 'corpus-id': '1', score: 1 },
      { 'query-id': '5', 'corpus-id': '2', score: 1 },
    ],
  );
});
