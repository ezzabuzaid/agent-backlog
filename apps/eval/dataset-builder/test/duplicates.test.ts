import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { HfDatasetLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';

import { BacklogRepository } from '@agent-backlog/backlog-store';

const notesThatCount = [
  'closed: duplicate of #1.',
  'closed: dup of #1.',
  'closed: same as #1.',
  'The same as #1.',
  'closed: superseded by #1.',
  'closed: merged into #1.',
  'closed: folded into #1.',
  'closed: subsumed by #1.',
  'closed: subsumed into #1.',
  'closed: subsumed in #1.',
  'closed: replaced by #1.',
  'closed: covered by #1.',
  'closed: covered in #1.',
  'Closed (UI triage 2026-11-19): duplicate of #1 (search by title)',
  'CLOSED AS A DUPLICATE of #1',
  'DUPLICATE OF #1',
  '2026-11-27: closed, folded into #1 (Ezz)',
  'DONE 2026-11-29: folded into #1 step 4',
  '2026-12-10 DONE as a duplicate of #1: the same file',
  'Closed in the triage of 2026-11-19 as a duplicate of #1.',
  'The search reads titles only. Duplicate of #1.',
  'The search reads titles only; same as #1',
  'The search reads titles only\n\n  Superseded by #1',
  "(same as #8's rule) same as #1",
  'Same as #1. Duplicate of #8.',
];

const notesThatDoNot = [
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

// A title that names its answer would leave the query out.
const itemsWithNotes = (notes: readonly string[]) =>
  notes.map((note) => ({
    title: note.replaceAll('#', 'item '),
    description: note,
  }));

// The backlog gives each item the id of its key: they count from 1.
const items = {
  1: { title: 'Search the backlog', description: 'by title' },
  2: {
    title: 'Rank by score; #3 merged in (same order); see #30; keep ties',
    description:
      'Rank by  score;\n\n- title first.\n\nClosed: duplicate of #3 (Order the results).\nThe work moved on in #4.\nSee #30.\n\nMeasured on dev.\n',
  },
  3: { title: 'Order the results', description: 'best first' },
  4: { title: 'Sort the results; as #3 does', description: 'Duplicate of #2.' },
  5: { title: 'Trim the output', description: 'Same as #7' },
  6: { title: 'Shorten the output', description: 'Short.\nDuplicate of #7' },
  7: { title: 'Print less', description: 'folded into #8' },
  8: { title: 'Print one line an item', description: 'Takes over #7.' },
  9: { title: 'Lock the release', description: 'by hand' },
  10: { title: 'Freeze the release', description: 'duplicate of #9' },
  11: { title: 'Close the release', description: 'duplicate of #10' },
  12: { title: 'Keep the release', description: 'duplicate of #9' },
  13: { title: 'Print each item once', description: 'duplicate of #8' },
  14: { title: 'Open an item', description: 'Duplicate of #15' },
  15: { title: 'Show an item', description: 'Duplicate of #14' },
  16: { title: 'Names itself', description: 'same as #16' },
  17: { title: 'Names a removed item', description: 'duplicate of #18' },
  18: { title: 'Removed', description: 'by title' },
  19: { title: 'Find it (search.ts, #1)', description: 'duplicate of #1' },
  20: { title: 'Find it, like #1', description: 'duplicate of #1' },
  21: { title: 'Find it, as #10 does', description: 'duplicate of #1' },
  22: { title: 'Cut the output', description: 'duplicate of #6' },
};

test('the published duplicates', async (t) => {
  await using home = await new TemporaryFiles().directory('duplicates-', {
    files: {
      'releases/agent-backlog-search/.gitkeep': '',
      'releases/agent-backlog-duplicates/.gitkeep': '',
      'src/gold/search/card.md': '# The searches\n',
      'src/gold/duplicates/card.md': '# The duplicates\n',
    },
  });
  await mkdir(join(home.path, '.claude/projects'), { recursive: true });
  const store = new BacklogRepository(join(home.path, '.agent-backlog'));
  const filed: ReturnType<typeof store.create>[] = [];
  try {
    for (const item of [
      ...Object.values(items),
      ...itemsWithNotes([...notesThatCount, ...notesThatDoNot]),
    ])
      filed.push(
        store.create(
          {
            name: 'agent-backlog',
            gitCommonDirectory: '/work/agent-backlog/.git',
          },
          { ...item, kind: 'feature', workType: 'change' },
        ),
      );
    store.remove(18);
  } finally {
    store.close();
  }

  const run = (script: string) =>
    new Command(
      process.execPath,
      [
        '--conditions=@agent-backlog/source',
        join(import.meta.dirname, '../src', script),
      ],
      { cwd: home.path, env: { HOME: home.path }, clock: globalThis },
    ).run();
  const refresh = await run('refresh.ts');
  assert.equal(refresh.exitCode, 0, refresh.output);
  const draft = await run('draft.ts');
  assert.equal(draft.exitCode, 0, draft.output);

  const folder = join(home.path, 'output/agent-backlog-duplicates');
  const splits = await Promise.all(
    ['dev', 'test'].map(async (split) => ({
      split,
      ...(await new HfDatasetLayout({
        subset: 'duplicate',
        split,
        queries: {
          fields: [],
          parse: ({ text, at, group }) => ({ text, at, group }),
          stringify: (query) => query,
        },
      }).read(new DirFileSystem(folder))),
    })),
  );
  const queries = splits.flatMap((side) =>
    [...side.queries].map(([id, query]) => ({
      ...query,
      id: Number(id),
      split: side.split,
      answers: Object.fromEntries(side.qrels.case(id).expected),
    })),
  );

  await t.test(
    'an item with a note that counts asks for the earlier item, and the pairs that share an item are one group, on one side',
    () => {
      assert.deepEqual(
        Object.fromEntries(
          queries.map(({ text, answers, group, split }) => [
            text,
            { answers, group, split },
          ]),
        ),
        {
          'Order the results': { answers: { 2: 1 }, group: '2', split: 'dev' },
          'Sort the results; as #3 does': {
            answers: { 2: 1 },
            group: '2',
            split: 'dev',
          },
          'Print less': { answers: { 5: 1, 6: 1 }, group: '5', split: 'test' },
          'Cut the output': { answers: { 6: 1 }, group: '5', split: 'test' },
          'Freeze the release': { answers: { 9: 1 }, group: '9', split: 'dev' },
          'Close the release': { answers: { 10: 1 }, group: '9', split: 'dev' },
          'Keep the release': { answers: { 9: 1 }, group: '9', split: 'dev' },
          'Print each item once': {
            answers: { 8: 1 },
            group: '8',
            split: 'dev',
          },
          'Show an item': { answers: { 14: 1 }, group: '14', split: 'dev' },
          'Find it, as #10 does': {
            answers: { 1: 1 },
            group: '1',
            split: 'test',
          },
          ...Object.fromEntries(
            itemsWithNotes(notesThatCount).map(({ title }) => [
              title,
              { answers: { 1: 1 }, group: '1', split: 'test' },
            ]),
          ),
        },
      );
    },
  );

  await t.test('a query is dated by when its item was filed', () => {
    const filedAt = new Map(filed.map((item) => [item.id, item.createdAtMs]));
    assert.deepEqual(
      queries.map(({ id, at }) => ({ id, at })),
      queries.map(({ id }) => ({
        id,
        at: new Date(Number(filedAt.get(id))).toISOString(),
      })),
    );
  });

  await t.test(
    'an item that asks for nothing is counted by reason',
    async () => {
      const lock: unknown = JSON.parse(
        await readFile(join(folder, 'release.lock.json'), 'utf8'),
      );
      assert.partialDeepStrictEqual(lock, {
        funnel: {
          gold_duplicates_queries: {
            answer_missing: 1,
            answer_not_earlier: 1,
            query_names_answer: 2,
          },
        },
      });
    },
  );

  await t.test(
    'the corpus holds each item as filed, and an answer without what names the items that ask for it',
    async () => {
      const [{ corpus } = { corpus: [] }] = splits;
      const answers = new Map([
        [
          2,
          {
            title: 'Rank by score; see #30; keep ties',
            text: 'Rank by  score;\n\n- title first.\n\nSee #30.\n\nMeasured on dev.\n',
          },
        ],
        [5, { title: 'Trim the output', text: '' }],
        [6, { title: 'Shorten the output', text: 'Short.' }],
        [14, { title: 'Open an item', text: '' }],
      ]);
      assert.deepEqual(
        new Map(await Array.fromAsync(corpus)),
        new Map(
          filed
            .filter(({ id }) => id !== 18)
            .map(({ id, title, description }) => [
              String(id),
              answers.get(id) ?? { title, text: description },
            ]),
        ),
      );
    },
  );
});
