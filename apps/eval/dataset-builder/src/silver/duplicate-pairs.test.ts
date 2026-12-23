import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { runRefreshOnItems } from '../testing/run-refresh-on-items.ts';

type Note = { readonly title: string; readonly description: string };

async function build(
  folder: string,
  notes: readonly Note[],
  removed: readonly number[] = [],
) {
  await runRefreshOnItems(folder, notes, removed);

  using database = open(join(folder, 'output/warehouse.sqlite'), {
    readOnly: true,
  });
  return database
    .prepare(
      'SELECT query_item_id, query, answer_item_id, kept, reason FROM silver_duplicate_pairs ORDER BY query_item_id, answer_item_id',
    )
    .all()
    .map((row) => ({ ...row }));
}

const earlier = { title: 'Search the backlog', description: 'by title' };

test('each phrase of a duplicate note pairs the title with the earlier item it names', async () => {
  await using folder = await new TemporaryFiles().directory('duplicates-');
  const phrases = [
    'duplicate of #1',
    'dup of #1',
    'same as #1',
    'the same as #1',
    'superseded by #1',
    'merged into #1',
    'folded into #1',
    'subsumed by #1',
    'subsumed into #1',
    'subsumed in #1',
    'replaced by #1',
    'covered by #1',
    'covered in #1',
  ];

  const pairs = await build(folder.path, [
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

test('a note that opens its sentence, or ends one that starts with Closed, counts', async () => {
  await using folder = await new TemporaryFiles().directory('duplicates-');
  const descriptions = [
    'Closed (UI triage 2026-11-19): duplicate of #1 (search by title)',
    'CLOSED AS A DUPLICATE of #1',
    '2026-11-27: closed, folded into #1 (Ezz)',
    'DONE 2026-11-29: folded into #1 step 4',
    'Closed in the triage of 2026-11-19 as a duplicate of #1.',
    'The search reads titles only. Duplicate of #1.',
    'The search reads titles only; same as #1',
    'The search reads titles only\n\n  Superseded by #1',
  ];

  const pairs = await build(folder.path, [
    earlier,
    ...descriptions.map((description, at) => ({
      title: `query ${at + 2}`,
      description,
    })),
  ]);

  assert.deepEqual(
    pairs,
    descriptions.map((_, at) => ({
      query_item_id: at + 2,
      query: `query ${at + 2}`,
      answer_item_id: 1,
      kept: 1,
      reason: null,
    })),
  );
});

test('a note that is denied, or speaks of another item or of a part of one, gives no pair', async () => {
  await using folder = await new TemporaryFiles().directory('duplicates-');
  const descriptions = [
    'That protocol is not the same as #1.',
    'Not the same as #1 (port race)',
    'Not folded into #1 (eval roots stay apart)',
    'Closed: not a duplicate of #1, which is about the index',
    'Closed: #2 is the duplicate of #1',
    'not covered by #1',
    'Closed in triage (48): duplicates of #1 (#2, #3)',
    '#2 closed as a duplicate of #1. PROGRESS 2026-12-01: the index is in.',
    '#2 also supersedes #1. Closed here.',
    'Supersedes #1.',
    'Duplicates #1',
    'Duplicate #1',
    "Merged into #1's plan",
    'Merged into #1’s plan',
    "the remove-API question is superseded by #1's proposal",
    'Related risk, the same as #1: the lock is never released',
    'The lock is never released (same as #1)',
    'see #1 for the search',
    "same as #5's rule, same as #1",
  ];

  const pairs = await build(folder.path, [
    earlier,
    ...descriptions.map((description) => ({ title: description, description })),
  ]);

  assert.deepEqual(pairs, []);
});

test('an item that says it is the same work as a later one answers the title of the later one', async () => {
  await using folder = await new TemporaryFiles().directory('duplicates-');

  const pairs = await build(folder.path, [
    { title: 'Search the backlog', description: 'Closed: duplicate of #2' },
    { title: 'Find an item by its title', description: 'by title' },
  ]);

  assert.deepEqual(pairs, [
    {
      query_item_id: 2,
      query: 'Find an item by its title',
      answer_item_id: 1,
      kept: 1,
      reason: null,
    },
  ]);
});

test('an item that two earlier items name as their duplicate has both as answers', async () => {
  await using folder = await new TemporaryFiles().directory('duplicates-');

  const pairs = await build(folder.path, [
    { title: 'Search the backlog', description: 'Duplicate of #3' },
    { title: 'Look up an item', description: 'Same as #3' },
    { title: 'Find an item by its title', description: 'by title' },
  ]);

  assert.deepEqual(
    pairs,
    [1, 2].map((answer) => ({
      query_item_id: 3,
      query: 'Find an item by its title',
      answer_item_id: answer,
      kept: 1,
      reason: null,
    })),
  );
});

test('two items that name each other as duplicates give one pair', async () => {
  await using folder = await new TemporaryFiles().directory('duplicates-');

  const pairs = await build(folder.path, [
    { title: 'Search the backlog', description: 'Duplicate of #2' },
    { title: 'Find an item by its title', description: 'Duplicate of #1' },
  ]);

  assert.deepEqual(pairs, [
    {
      query_item_id: 2,
      query: 'Find an item by its title',
      answer_item_id: 1,
      kept: 1,
      reason: null,
    },
  ]);
});

test('an item taken over by a later one, one that names a missing item and one that names itself give pairs that do not count, with the reason', async () => {
  await using folder = await new TemporaryFiles().directory('duplicates-');

  const pairs = await build(
    folder.path,
    [
      { title: 'taken over by a later item', description: 'folded into #3' },
      { title: 'removed', description: 'by title' },
      { title: 'names a removed item', description: 'duplicate of #2' },
      { title: 'names itself', description: 'same as #4' },
      { title: 'names a later removed item', description: 'duplicate of #6' },
      { title: 'removed too', description: 'by title' },
    ],
    [2, 6],
  );

  assert.deepEqual(pairs, [
    {
      query_item_id: 1,
      query: 'taken over by a later item',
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
    {
      query_item_id: 5,
      query: 'names a later removed item',
      answer_item_id: 6,
      kept: 0,
      reason: 'answer_missing',
    },
  ]);
});

test('a description with two duplicate notes gives the pair of the first', async () => {
  await using folder = await new TemporaryFiles().directory('duplicates-');

  const pairs = await build(folder.path, [
    earlier,
    { title: 'Rank the backlog', description: 'by score' },
    { title: 'two notes', description: 'same as #2, duplicate of #1' },
  ]);

  assert.deepEqual(pairs, [
    {
      query_item_id: 3,
      query: 'two notes',
      answer_item_id: 2,
      kept: 1,
      reason: null,
    },
  ]);
});

test('a note after a bracketed possessive one in its sentence counts', async () => {
  await using folder = await new TemporaryFiles().directory('duplicates-');

  const pairs = await build(folder.path, [
    earlier,
    { title: 'Rank the backlog', description: 'by score' },
    { title: 'two notes', description: "(same as #2's rule) same as #1" },
  ]);

  assert.deepEqual(pairs, [
    {
      query_item_id: 3,
      query: 'two notes',
      answer_item_id: 1,
      kept: 1,
      reason: null,
    },
  ]);
});

test('a pair whose query names its answer does not count, with the reason', async () => {
  await using folder = await new TemporaryFiles().directory('duplicates-');

  const pairs = await build(folder.path, [
    earlier,
    { title: 'Find an item (search.ts, #1)', description: 'duplicate of #1' },
    { title: 'Find an item, like #1', description: 'duplicate of #1' },
    { title: 'Find an item, as #10 does', description: 'duplicate of #1' },
    { title: 'Look up an item, as #1 does', description: 'duplicate of #4' },
  ]);

  assert.deepEqual(
    pairs.map(({ query_item_id, kept, reason }) => ({
      query_item_id,
      kept,
      reason,
    })),
    [
      { query_item_id: 2, kept: 0, reason: 'query_names_answer' },
      { query_item_id: 3, kept: 0, reason: 'query_names_answer' },
      { query_item_id: 4, kept: 1, reason: null },
      { query_item_id: 5, kept: 1, reason: null },
    ],
  );
});
