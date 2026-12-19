import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import { Pipeline } from '@eltjs/elt';
import { SQLiteSyncHistory } from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';
import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { openBronze } from './bronze.ts';

const SESSION = '7f1c2a90-0000-4000-8000-0000000000e5';

const repository = {
  name: 'agent-backlog',
  gitCommonDirectory: '/work/agent-backlog/.git',
};

// One run of bronze's backlog connection, with what each stream wrote.
async function pass(root: string, backlog: string) {
  const bronze = await openBronze({
    root: join(root, 'claude'),
    path: join(root, 'raw', 'bronze.sqlite'),
    backlog,
  });
  const results = await new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [bronze.backlog],
    admission: new SemaphoreSlim(1),
  }).run();
  return Object.fromEntries(
    results.map(({ copy, count, deleted }) => [
      copy.from.name,
      { written: count, deleted },
    ]),
  );
}

function bronzeRows(root: string, sql: string) {
  using database = open(join(root, 'raw', 'bronze.sqlite'), {
    readOnly: true,
  });
  return database
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));
}

test('an item edited between two passes keeps only its newest version in bronze, with the status the store derives', async () => {
  await using dir = await new TemporaryFiles().directory('backlog-');
  const store = new BacklogRepository(dir.path);
  try {
    store.create(repository, {
      title: 'Search the backlog',
      description: 'by title',
      kind: 'feature',
      workType: 'change',
    });
    await pass(dir.path, store.databasePath);
    const before = bronzeRows(
      dir.path,
      'SELECT id, version, status FROM backlog_items',
    );

    store.update(1, { description: 'by title; done: the answer is #42' });
    const { completedAtMs } = store.setStatus(1, 'done');
    const second = await pass(dir.path, store.databasePath);

    assert.deepEqual(before, [{ id: 1, version: 1, status: 'open' }]);
    assert.deepEqual(second['backlog_items'], { written: 1, deleted: 0 });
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
  const store = new BacklogRepository(dir.path);
  try {
    store.create(
      repository,
      { title: 'Search the backlog', kind: 'feature', workType: 'change' },
      [],
      { session: SESSION, action: 'add' },
    );
    await pass(dir.path, store.databasePath);

    store.update(
      1,
      { description: 'by title' },
      { session: SESSION, action: 'update' },
    );
    const second = await pass(dir.path, store.databasePath);

    const [add, update] = store.eventsOf(SESSION, [1])[1] ?? [];
    assert.deepEqual(second['item_events'], { written: 2, deleted: 0 });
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
  const store = new BacklogRepository(dir.path);
  try {
    store.create(repository, {
      title: 'Search the backlog',
      kind: 'feature',
      workType: 'change',
    });
    await pass(dir.path, store.databasePath);

    store.remove(1);
    const second = await pass(dir.path, store.databasePath);

    assert.deepEqual(second, {
      backlog_items: { written: 0, deleted: 1 },
      item_events: { written: 0, deleted: 0 },
      backlog_item_tombstones: { written: 1, deleted: 0 },
    });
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
  const store = new BacklogRepository(dir.path);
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
    const first = await pass(dir.path, store.databasePath);

    const second = await pass(dir.path, store.databasePath);

    assert.deepEqual(first, {
      backlog_items: { written: 1, deleted: 0 },
      item_events: { written: 1, deleted: 0 },
      backlog_item_tombstones: { written: 1, deleted: 0 },
    });
    assert.deepEqual(second, {
      backlog_items: { written: 0, deleted: 0 },
      item_events: { written: 1, deleted: 0 },
      backlog_item_tombstones: { written: 0, deleted: 0 },
    });
  } finally {
    store.close();
  }
});
