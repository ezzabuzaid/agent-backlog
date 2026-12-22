import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { runRefresh } from '../testing/run-refresh.ts';

const SESSION = '7f1c2a90-0000-4000-8000-0000000000e5';

const repository = {
  name: 'agent-backlog',
  gitCommonDirectory: '/work/agent-backlog/.git',
};

function bronzeRows(root: string, sql: string) {
  using database = open(join(root, 'output/warehouse.sqlite'), {
    readOnly: true,
  });
  return database
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));
}

test('an item edited between two passes keeps only its newest version in bronze, with the status the store derives', async () => {
  await using dir = await new TemporaryFiles().directory('backlog-');
  await mkdir(join(dir.path, '.claude', 'projects'), { recursive: true });
  const store = new BacklogRepository(join(dir.path, '.agent-backlog'));
  try {
    store.create(repository, {
      title: 'Search the backlog',
      description: 'by title',
      kind: 'feature',
      workType: 'change',
    });
    await runRefresh(dir.path);
    const before = bronzeRows(
      dir.path,
      'SELECT id, version, status FROM backlog_items',
    );

    store.update(1, { description: 'by title; done: the answer is #42' });
    const { completedAtMs } = store.setStatus(1, 'done');
    const second = await runRefresh(dir.path);

    assert.deepEqual(before, [{ id: 1, version: 1, status: 'open' }]);
    assert.equal(second[3], 'backlog_items: 1 rows (1 written, 0 deleted)');
    assert.deepEqual(
      bronzeRows(
        dir.path,
        'SELECT id, version, description, completed_at_ms, status FROM backlog_items',
      ),
      [
        {
          id: 1,
          version: 3,
          description: 'by title; done: the answer is #42',
          completed_at_ms: completedAtMs,
          status: 'done',
        },
      ],
    );
  } finally {
    store.close();
  }
});

test('each pass copies every event again in full, since item_events has no key', async () => {
  await using dir = await new TemporaryFiles().directory('backlog-');
  await mkdir(join(dir.path, '.claude', 'projects'), { recursive: true });
  const store = new BacklogRepository(join(dir.path, '.agent-backlog'));
  try {
    store.create(
      repository,
      { title: 'Search the backlog', kind: 'feature', workType: 'change' },
      [],
      { session: SESSION, action: 'add' },
    );
    await runRefresh(dir.path);

    store.update(
      1,
      { description: 'by title' },
      { session: SESSION, action: 'update' },
    );
    const second = await runRefresh(dir.path);

    const [add, update] = store.eventsOf(SESSION, [1])[1] ?? [];
    assert.equal(second[4], 'item_events: 2 rows (2 written, 0 deleted)');
    assert.deepEqual(
      bronzeRows(
        dir.path,
        'SELECT item_id, session, action, at_ms FROM item_events ORDER BY at_ms',
      ),
      [
        { item_id: 1, session: SESSION, action: 'add', at_ms: add?.atMs },
        {
          item_id: 1,
          session: SESSION,
          action: 'update',
          at_ms: update?.atMs,
        },
      ],
    );
  } finally {
    store.close();
  }
});

test('a removed item leaves bronze and its tombstone is copied', async () => {
  await using dir = await new TemporaryFiles().directory('backlog-');
  await mkdir(join(dir.path, '.claude', 'projects'), { recursive: true });
  const store = new BacklogRepository(join(dir.path, '.agent-backlog'));
  try {
    store.create(repository, {
      title: 'Search the backlog',
      kind: 'feature',
      workType: 'change',
    });
    await runRefresh(dir.path);

    store.remove(1);
    const second = await runRefresh(dir.path);

    assert.deepEqual(second.slice(3, 6), [
      'backlog_items: 0 rows (0 written, 1 deleted)',
      'item_events: 0 rows (0 written, 0 deleted)',
      'backlog_item_tombstones: 1 rows (1 written, 0 deleted)',
    ]);
    assert.deepEqual(bronzeRows(dir.path, 'SELECT id FROM backlog_items'), []);
    assert.deepEqual(
      bronzeRows(
        dir.path,
        'SELECT item_id, version FROM backlog_item_tombstones',
      ),
      [{ item_id: 1, version: 2 }],
    );
  } finally {
    store.close();
  }
});

test('a second pass over an unchanged backlog writes no item or tombstone row', async () => {
  await using dir = await new TemporaryFiles().directory('backlog-');
  await mkdir(join(dir.path, '.claude', 'projects'), { recursive: true });
  const store = new BacklogRepository(join(dir.path, '.agent-backlog'));
  try {
    store.create(
      repository,
      {
        title: 'Search the backlog',
        kind: 'feature',
        workType: 'change',
        source: 'review',
      },
      [],
      { session: SESSION, action: 'add' },
    );
    const dropped = store.create(repository, {
      title: 'Drop the old index',
      kind: 'debt',
      workType: 'internal',
    });
    store.remove(dropped.id);
    const first = await runRefresh(dir.path);

    const second = await runRefresh(dir.path);

    assert.deepEqual(first.slice(3, 6), [
      'backlog_items: 1 rows (1 written, 0 deleted)',
      'item_events: 1 rows (1 written, 0 deleted)',
      'backlog_item_tombstones: 1 rows (1 written, 0 deleted)',
    ]);
    assert.deepEqual(second.slice(3, 6), [
      'backlog_items: 1 rows (0 written, 0 deleted)',
      'item_events: 1 rows (1 written, 0 deleted)',
      'backlog_item_tombstones: 1 rows (0 written, 0 deleted)',
    ]);
  } finally {
    store.close();
  }
});
