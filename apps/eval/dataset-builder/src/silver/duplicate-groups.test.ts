import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { runSilver } from '../testing/run-silver.ts';

// Copied from build() of duplicate-pairs.test.ts; this copy takes descriptions
// only, removes no item and reads the groups.
async function build(folder: string, descriptions: readonly string[]) {
  await mkdir(join(folder, '.claude', 'projects'), { recursive: true });
  const store = new BacklogRepository(join(folder, '.agent-backlog'));
  try {
    for (const [at, description] of descriptions.entries())
      store.create(
        {
          name: 'agent-backlog',
          gitCommonDirectory: '/work/agent-backlog/.git',
        },
        {
          title: `item ${at + 1}`,
          description,
          kind: 'feature',
          workType: 'change',
        },
      );
  } finally {
    store.close();
  }
  await runSilver(folder);

  using database = open(join(folder, 'output/warehouse.sqlite'), {
    readOnly: true,
  });
  return database
    .prepare(
      'SELECT query_id, group_key FROM silver_duplicate_groups ORDER BY CAST(query_id AS INTEGER)',
    )
    .all()
    .map((row) => ({ ...row }));
}

test('two pairs that share no item are two groups', async () => {
  await using folder = await new TemporaryFiles().directory('groups-');

  const groups = await build(folder.path, [
    'by title',
    'duplicate of #1',
    'by score',
    'duplicate of #3',
  ]);

  assert.deepEqual(groups, [
    { query_id: '2', group_key: '1' },
    { query_id: '4', group_key: '3' },
  ]);
});

test('a query with two answers is one row, in one group with the other query of an answer', async () => {
  await using folder = await new TemporaryFiles().directory('groups-');

  const groups = await build(folder.path, [
    'Duplicate of #3',
    'Same as #3',
    'by title',
    'duplicate of #2',
  ]);

  assert.deepEqual(groups, [
    { query_id: '3', group_key: '1' },
    { query_id: '4', group_key: '1' },
  ]);
});

test('a chain of pairs and a second query of its last answer are one group, keyed by the smallest id as a number', async () => {
  await using folder = await new TemporaryFiles().directory('groups-');
  const unpaired = Array.from({ length: 8 }, () => 'by title');

  const groups = await build(folder.path, [
    ...unpaired,
    'by score',
    'duplicate of #9',
    'duplicate of #10',
    'duplicate of #9',
  ]);

  assert.deepEqual(groups, [
    { query_id: '10', group_key: '9' },
    { query_id: '11', group_key: '9' },
    { query_id: '12', group_key: '9' },
  ]);
});

test('three items that are all paired with each other are one group', async () => {
  await using folder = await new TemporaryFiles().directory('groups-');

  const groups = await build(folder.path, [
    'Duplicate of #3',
    'duplicate of #1',
    'duplicate of #2',
  ]);

  assert.deepEqual(groups, [
    { query_id: '2', group_key: '1' },
    { query_id: '3', group_key: '1' },
  ]);
});

test('a pair that does not count gives no row and joins no groups', async () => {
  await using folder = await new TemporaryFiles().directory('groups-');

  const groups = await build(folder.path, [
    'folded into #3',
    'by title',
    'duplicate of #2',
    'duplicate of #1',
  ]);

  assert.deepEqual(groups, [
    { query_id: '3', group_key: '2' },
    { query_id: '4', group_key: '1' },
  ]);
});
