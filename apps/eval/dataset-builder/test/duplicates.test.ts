import assert from 'node:assert/strict';
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { HfDatasetLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';

import { BacklogRepository } from '@agent-backlog/backlog-store';

const notesOfTheSameWork = [
  'closed: duplicate of #1.',
  'closed: dup of #1.',
  'closed: same as #1.',
  'The same as #1.',
  'Closed (UI triage 2026-11-19): duplicate of #1 (search by title)',
  'CLOSED AS A DUPLICATE of #1',
  'DUPLICATE OF #1',
  '2026-12-10 DONE as a duplicate of #1: the same file',
  'Closed in the triage of 2026-11-19 as a duplicate of #1.',
  'The search reads titles only. Duplicate of #1.',
  'The search reads titles only; same as #1',
  "(same as #8's rule) same as #1",
  'Same as #1. Duplicate of #8.',
  'CLOSED 2026-12-25 02:23 (session x; second read: ~/a/review.md): Duplicate of #1.',
  'CLOSED (recovered by #8; read twice): duplicate of #1',
  'Closed (not urgent; Duplicate of #1; see review.md)',
  'Ranks by score (title first\nThe index is in. Closed for step a) as a duplicate of #1',
  'The index is in. Closed for step a) as a duplicate of #1',
];

const notesOfATakeover = [
  'closed: superseded by #1.',
  'closed: merged into #1.',
  'closed: folded into #1.',
  'closed: subsumed by #1.',
  'closed: subsumed into #1.',
  'closed: subsumed in #1.',
  'closed: replaced by #1.',
  'closed: covered by #1.',
  'closed: covered in #1.',
  '2026-11-27: closed, folded into #1 (Ezz)',
  'DONE 2026-11-29: folded into #1 step 4',
  'The search reads titles only\n\n  Superseded by #1',
];

const notesThatDoNot = [
  'That protocol is not the same as #1.',
  'Not the same as #1 (port race)',
  'Not folded into #1 (eval roots stay apart)',
  'Closed: not a duplicate of #1, which is about the index',
  'Closed: #2 is the duplicate of #1',
  'Closed by the sibling (#8), which was merged into #1.',
  'Closed, and (not as first written) a duplicate of #1.',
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
  23: { title: 'Tag an item', description: 'duplicate of #24' },
  24: { title: 'Label an item', description: 'folded into #23' },
  25: { title: 'Copy the backlog', description: 'duplicate of #26' },
  26: { title: 'Export the backlog', description: 'folded into #9' },
  27: { title: 'Joins a removed item', description: 'folded into #18' },
  28: { title: 'Find it, after #1', description: 'folded into #1' },
};

// The draft refuses a dataset with no query, so the searches need one session
// that ran one. Its lines are copied from transcript() of search.test.ts; this
// copy writes one call at one time. #9556 extracts every copy.
async function writeSearch(home: string): Promise<void> {
  const session = '7f1c2a90-0000-4000-8000-0000000000d9';
  const common = {
    isSidechain: false,
    userType: 'external',
    entrypoint: 'cli',
    cwd: '/work',
    sessionId: session,
    version: '2.1.332',
    timestamp: '2026-12-18T09:00:00.000Z',
  };
  const id = 'toolu-search';
  const command = 'agent-backlog items list -q "release lock"';
  const entries = [
    {
      ...common,
      parentUuid: null,
      type: 'user',
      uuid: 'u-typed',
      message: { role: 'user', content: 'find the item' },
      origin: { kind: 'human' },
      promptSource: 'typed',
    },
    {
      ...common,
      parentUuid: 'u-typed',
      type: 'assistant',
      uuid: `u-${id}`,
      requestId: `req-${id}`,
      message: {
        model: 'claude-opus-5-5',
        id: `msg-${id}`,
        type: 'message',
        role: 'assistant',
        content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }],
        stop_reason: 'tool_use',
      },
    },
    {
      ...common,
      parentUuid: `u-${id}`,
      type: 'user',
      uuid: `u-result-${id}`,
      message: {
        role: 'user',
        content: [
          {
            tool_use_id: id,
            type: 'tool_result',
            content: '└  Done.',
            is_error: false,
          },
        ],
      },
      toolUseResult: { stdout: '└  Done.' },
    },
  ];
  const transcripts = join(home, '.claude/projects/-work');
  await mkdir(transcripts, { recursive: true });
  const file = join(transcripts, `${session}.jsonl`);
  await writeFile(
    file,
    `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
  );
  const modified = new Date(Date.now() - 86_400_000);
  await utimes(file, modified, modified);
}

test('the published duplicates of items that the backlog recorded as completed into another', async (t) => {
  await using home = await new TemporaryFiles().directory('duplicates-', {
    files: {
      'releases/agent-backlog-search/.gitkeep': '',
      'releases/agent-backlog-duplicates/.gitkeep': '',
      'releases/agent-backlog-duplicate-judge/.gitkeep': '',
      'src/gold/search/card.md': '# The searches\n',
      'src/gold/duplicates/card.md': '# The duplicates\n',
      'src/gold/duplicate-judge/card.md': '# The pairs\n',
    },
  });
  await writeSearch(home.path);
  const changeBacklog = (change: (store: BacklogRepository) => void) => {
    const store = new BacklogRepository(join(home.path, '.agent-backlog'));
    try {
      change(store);
    } finally {
      store.close();
    }
  };
  const run = (script: string) =>
    new Command(
      process.execPath,
      [
        '--conditions=@agent-backlog/source',
        join(import.meta.dirname, '../src', script),
      ],
      { cwd: home.path, env: { HOME: home.path }, clock: globalThis },
    ).run();
  const publishedPairs = async () => {
    const refresh = await run('refresh.ts');
    assert.equal(refresh.exitCode, 0, refresh.output);
    const draft = await run('draft.ts');
    assert.equal(draft.exitCode, 0, draft.output);
    assert.deepEqual(
      Array.from(
        draft.stdout.matchAll(
          /^agent-backlog-duplicates (\S+ \S+): [1-9]\d* queries$/gm,
        ),
        ([, side]) => side,
      ),
      [
        'duplicate dev',
        'duplicate test',
        'merged-later dev',
        'merged-later test',
      ],
    );
    const splits = await Promise.all(
      ['duplicate', 'merged-later'].flatMap((subset) =>
        ['dev', 'test'].map(async (split) => {
          const { queries, qrels } = await new HfDatasetLayout({
            subset,
            split,
            queries: {
              fields: [],
              parse: ({ text }) => ({ text }),
              stringify: (query) => query,
            },
          }).read(
            new DirFileSystem(
              join(home.path, 'output/agent-backlog-duplicates'),
            ),
          );
          return [...queries].map(([id, query]) => ({
            ...query,
            subset,
            answers: Object.fromEntries(qrels.case(id).expected),
          }));
        }),
      ),
    );
    return splits
      .flat()
      .toSorted((one, other) =>
        JSON.stringify(one).localeCompare(JSON.stringify(other)),
      );
  };
  // Group 1 is on test and group 2 on dev, and each subset has a pair of both in
  // each build: a card that lists one split gives it for every split.
  changeBacklog((store) => {
    for (const [title, description] of [
      ['Sort the results', 'by score'],
      ['Search the backlog', 'by title'],
      ['Find an item', 'by its words'],
      ['Find an item by meaning', 'with a model'],
      ['Look an item up', 'Closed: duplicate of #2.'],
      ['Order the results', 'best first'],
      ['Rank the results', 'by date'],
      ['Reverse the results', 'worst first'],
      ['Search by id', 'one item'],
      ['Open an item', 'Closed: duplicate of #11.'],
      ['Show an item', 'all of it'],
      ['Filter the items', 'Closed: duplicate of #2.'],
      ['Group the results', 'by kind'],
      ['Nest the results', 'under the kind'],
    ] as const)
      store.create(
        {
          name: 'agent-backlog',
          gitCommonDirectory: '/work/agent-backlog/.git',
        },
        { title, description, kind: 'feature', workType: 'change' },
      );
    store.complete(3, { kind: 'duplicate', itemId: 2 });
    store.complete(4, { kind: 'merged', itemId: 2 });
    store.complete(5, { kind: 'merged', itemId: 3 });
    store.complete(1, { kind: 'duplicate', itemId: 6 });
    store.complete(7, { kind: 'duplicate', itemId: 1 });
    store.complete(8, { kind: 'merged', itemId: 1 });
    store.complete(9, { kind: 'duplicate', itemId: 2 });
    store.complete(10);
    store.complete(11, { kind: 'merged', itemId: 10 });
    store.complete(12, { kind: 'duplicate', itemId: 2 });
    store.complete(13, { kind: 'merged', itemId: 14 });
  });

  const recorded = await publishedPairs();

  await t.test(
    'a record makes a pair of its kind with no note in the text, and it stands in place of a note of either item: one that names another item, and one that gives another kind',
    () => {
      assert.deepEqual(recorded, [
        { text: 'Filter the items', subset: 'duplicate', answers: { 2: 1 } },
        {
          text: 'Find an item by meaning',
          subset: 'merged-later',
          answers: { 2: 1 },
        },
        { text: 'Find an item', subset: 'duplicate', answers: { 2: 1 } },
        { text: 'Look an item up', subset: 'merged-later', answers: { 3: 1 } },
        { text: 'Order the results', subset: 'duplicate', answers: { 1: 1 } },
        { text: 'Rank the results', subset: 'duplicate', answers: { 1: 1 } },
        {
          text: 'Reverse the results',
          subset: 'merged-later',
          answers: { 1: 1 },
        },
        { text: 'Search by id', subset: 'duplicate', answers: { 2: 1 } },
        { text: 'Show an item', subset: 'merged-later', answers: { 10: 1 } },
      ]);
    },
  );

  await t.test(
    'an item that is recorded as merged into a later one is left out as answer_not_earlier',
    async () => {
      const lock: unknown = JSON.parse(
        await readFile(
          join(home.path, 'output/agent-backlog-duplicates/release.lock.json'),
          'utf8',
        ),
      );
      assert.partialDeepStrictEqual(lock, {
        funnel: {
          gold_duplicates_merged_later_queries: { answer_not_earlier: 1 },
        },
      });
    },
  );

  await t.test(
    'the next build has no pair of an item that was reopened, with a note or without one, only the new pair of an item whose record was replaced, at once or after a reopen, and the pair of its note for an item that was completed again with no record',
    async () => {
      changeBacklog((store) => {
        store.reopen(3);
        store.reopen(12);
        store.complete(7, { kind: 'merged', itemId: 6 });
        store.reopen(9);
        store.complete(9, { kind: 'duplicate', itemId: 6 });
        store.reopen(5);
        store.complete(5);
      });

      assert.deepEqual(await publishedPairs(), [
        {
          text: 'Find an item by meaning',
          subset: 'merged-later',
          answers: { 2: 1 },
        },
        { text: 'Look an item up', subset: 'duplicate', answers: { 2: 1 } },
        { text: 'Order the results', subset: 'duplicate', answers: { 1: 1 } },
        { text: 'Rank the results', subset: 'merged-later', answers: { 6: 1 } },
        {
          text: 'Reverse the results',
          subset: 'merged-later',
          answers: { 1: 1 },
        },
        { text: 'Search by id', subset: 'duplicate', answers: { 6: 1 } },
        { text: 'Show an item', subset: 'merged-later', answers: { 10: 1 } },
      ]);
    },
  );
});

test('the published duplicates', async (t) => {
  await using home = await new TemporaryFiles().directory('duplicates-', {
    files: {
      'releases/agent-backlog-search/.gitkeep': '',
      'releases/agent-backlog-duplicates/.gitkeep': '',
      'releases/agent-backlog-duplicate-judge/.gitkeep': '',
      'src/gold/search/card.md': '# The searches\n',
      'src/gold/duplicates/card.md': '# The duplicates\n',
      'src/gold/duplicate-judge/card.md': '# The pairs\n',
    },
  });
  await writeSearch(home.path);
  const store = new BacklogRepository(join(home.path, '.agent-backlog'));
  const filed: ReturnType<typeof store.create>[] = [];
  try {
    for (const item of [
      ...Object.values(items),
      ...itemsWithNotes([
        ...notesOfTheSameWork,
        ...notesOfATakeover,
        ...notesThatDoNot,
      ]),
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
    for (const { id } of filed) store.complete(id);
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
    [
      { subset: 'duplicate', split: 'dev' },
      { subset: 'duplicate', split: 'test' },
      { subset: 'merged-later', split: 'dev' },
      { subset: 'merged-later', split: 'test' },
    ].map(async ({ subset, split }) => ({
      subset,
      split,
      ...(await new HfDatasetLayout({
        subset,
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
      subset: side.subset,
      split: side.split,
      answers: Object.fromEntries(side.qrels.case(id).expected),
    })),
  );

  await t.test(
    'a note of the same work makes a pair of duplicate with grade 1: the later item asks for the earlier one',
    () => {
      assert.deepEqual(
        Object.fromEntries(
          queries
            .filter(({ subset }) => subset === 'duplicate')
            .map(({ text, answers, group, split }) => [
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
          'Label an item': {
            answers: { 23: 1 },
            group: '23',
            split: 'dev',
          },
          'Export the backlog': {
            answers: { 25: 1 },
            group: '9',
            split: 'dev',
          },
          ...Object.fromEntries(
            itemsWithNotes(notesOfTheSameWork).map(({ title }) => [
              title,
              { answers: { 1: 1 }, group: '1', split: 'test' },
            ]),
          ),
        },
      );
    },
  );

  await t.test(
    'a note that an earlier item took over the work makes a pair of merged-later with grade 1',
    () => {
      assert.deepEqual(
        Object.fromEntries(
          queries
            .filter(({ subset }) => subset === 'merged-later')
            .map(({ text, answers, group, split }) => [
              text,
              { answers, group, split },
            ]),
        ),
        {
          'Export the backlog': { answers: { 9: 1 }, group: '9', split: 'dev' },
          ...Object.fromEntries(
            itemsWithNotes(notesOfATakeover).map(({ title }) => [
              title,
              { answers: { 1: 1 }, group: '1', split: 'test' },
            ]),
          ),
        },
      );
    },
  );

  await t.test('no pair is in both subsets', () => {
    const pairs = queries.flatMap(({ id, answers }) =>
      Object.keys(answers).map((answer) => `${id} asks for ${answer}`),
    );
    assert.deepEqual(pairs, [...new Set(pairs)]);
  });

  await t.test(
    'no item is in dev and in test, over both subsets, as the one that asks or the one that answers',
    () => {
      const sides = Map.groupBy(
        queries.flatMap(({ id, answers, split }) =>
          [String(id), ...Object.keys(answers)].map((item) => ({
            item,
            split,
          })),
        ),
        ({ item }) => item,
      );
      const onTwoSides = [...sides].filter(
        ([, places]) => new Set(places.map(({ split }) => split)).size > 1,
      );
      assert.deepEqual(onTwoSides, []);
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
          gold_duplicates_merged_later_queries: {
            answer_missing: 1,
            answer_not_earlier: 1,
            query_names_answer: 1,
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
        [23, { title: 'Tag an item', text: '' }],
        [25, { title: 'Copy the backlog', text: '' }],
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
