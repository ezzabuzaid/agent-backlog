import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { Backlog } from '../sources/backlog.ts';
import { DuplicateNotes } from '../sources/duplicate-notes.ts';
import { refreshSilver } from './refresh.ts';

const repository = {
  name: 'agent-backlog',
  gitCommonDirectory: '/work/agent-backlog/.git',
};

type Note = { readonly title: string; readonly description: string };

// Files each note as an item, ids from 1 in order, removes the items of
// `removed`, and refreshes silver from that backlog as one elt run.
async function build(
  folder: string,
  notes: readonly Note[],
  removed: readonly number[] = [],
) {
  const root = join(folder, 'claude');
  await mkdir(join(root, 'projects'), { recursive: true });
  const store = new BacklogRepository(folder);
  try {
    for (const note of notes)
      store.create(repository, {
        ...note,
        kind: 'feature',
        workType: 'change',
      });
    for (const id of removed) store.remove(id);
  } finally {
    store.close();
  }
  const warehousePath = join(folder, 'warehouse.sqlite');
  await refreshSilver({
    root,
    backlogPath: store.databasePath,
    bronzePath: join(folder, 'raw', 'bronze.sqlite'),
    warehousePath,
  });

  using database = open(warehousePath, { readOnly: true });
  return {
    backlogPath: store.databasePath,
    pairs: database
      .prepare(
        'SELECT query_item_id, query, answer_item_id, kept, reason FROM silver_duplicate_pairs ORDER BY query_item_id',
      )
      .all()
      .map((row) => ({ ...row })),
  };
}

const earlier = { title: 'Search the backlog', description: 'by title' };

test('each phrase of a duplicate note pairs the title with the earlier item it names', async () => {
  await using folder = await new TemporaryFiles().directory('duplicates-');
  const phrases = [
    'duplicate of #1',
    'Duplicates #1',
    'dup of #1',
    'same as #1',
    'supersedes #1',
    'superseded by #1',
    'merged into #1',
    'folded into #1',
    'subsumed by #1',
    'replaced by #1',
    'covered by #1',
    'covered in #1',
  ];

  const { pairs } = await build(folder.path, [
    earlier,
    ...phrases.map((phrase, at) => ({
      title: `query ${at + 2}`,
      description: `closed: ${phrase}.`,
    })),
  ]);

  assert.deepEqual(
    pairs,
    phrases.map((_, at) => ({
      query_item_id: at + 2,
      query: `query ${at + 2}`,
      answer_item_id: 1,
      kept: 1,
      reason: null,
    })),
  );
});

test('a possessive, not covered by and a description with no note give no pair', async () => {
  await using folder = await new TemporaryFiles().directory('duplicates-');

  const { pairs } = await build(folder.path, [
    earlier,
    {
      title: 'possessive',
      description: "follows #1's rule, merged into #1's plan",
    },
    { title: 'negated', description: 'not covered by #1' },
    { title: 'plain', description: 'see #1 for the search' },
  ]);

  assert.deepEqual(pairs, []);
});

test('a note naming a later item or a missing one is kept as a pair that does not count, with its reason', async () => {
  await using folder = await new TemporaryFiles().directory('duplicates-');

  const { pairs } = await build(
    folder.path,
    [
      { title: 'names a later item', description: 'duplicate of #3' },
      { title: 'removed', description: 'by title' },
      { title: 'names a removed item', description: 'duplicate of #2' },
      { title: 'names itself', description: 'same as #4' },
    ],
    [2],
  );

  assert.deepEqual(pairs, [
    {
      query_item_id: 1,
      query: 'names a later item',
      answer_item_id: 3,
      kept: 0,
      reason: 'answer_not_earlier',
    },
    {
      query_item_id: 3,
      query: 'names a removed item',
      answer_item_id: 2,
      kept: 0,
      reason: 'answer_missing',
    },
    {
      query_item_id: 4,
      query: 'names itself',
      answer_item_id: 4,
      kept: 0,
      reason: 'answer_not_earlier',
    },
  ]);
});

test('the kept pairs are the pairs DuplicateNotes gives over the same items', async () => {
  await using folder = await new TemporaryFiles().directory('duplicates-');

  const { pairs, backlogPath } = await build(
    folder.path,
    [
      earlier,
      { title: 'a copy', description: 'Duplicate of #1.' },
      { title: 'later', description: 'superseded by #5' },
      { title: 'possessive', description: "merged into #1's search" },
      { title: 'gone', description: 'by title' },
      { title: 'names gone', description: 'replaced by #5 and #2' },
      { title: 'covered', description: 'covered in #2' },
      { title: 'negated', description: 'not covered by #2' },
    ],
    [5],
  );

  assert.deepEqual(
    pairs
      .filter(({ kept }) => kept === 1)
      .map(({ query_item_id, query, answer_item_id }) => ({
        queryId: String(query_item_id),
        query,
        answer: answer_item_id,
      })),
    new DuplicateNotes().pairs(new Backlog(backlogPath).items()),
  );
});
