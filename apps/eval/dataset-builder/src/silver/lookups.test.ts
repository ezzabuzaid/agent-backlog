import assert from 'node:assert/strict';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { refreshSilver } from './refresh.ts';

const SESSION = '7f1c2a90-0000-4000-8000-0000000000c2';
const START = Date.parse('2026-12-18T09:00:00.000Z');

type Bash = {
  readonly id: string;
  readonly command: string;
  readonly output: string;
};

// Copied from transcript() of backlog-calls.test.ts; this copy writes each
// step one second after the one before it, so a row shows which step's time
// it took, and an array of calls as the parallel tool calls of one step.
function transcript(steps: readonly (Bash | readonly Bash[])[]): string {
  const common = {
    isSidechain: false,
    userType: 'external',
    entrypoint: 'cli',
    cwd: '/work',
    sessionId: SESSION,
    version: '2.1.332',
  };
  const entries: Record<string, unknown>[] = [
    {
      ...common,
      timestamp: new Date(START).toISOString(),
      parentUuid: null,
      type: 'user',
      uuid: 'u-typed',
      message: { role: 'user', content: 'find the item' },
      origin: { kind: 'human' },
      promptSource: 'typed',
    },
  ];
  for (const [index, step] of steps.entries()) {
    const timestamp = new Date(START + (index + 1) * 1000).toISOString();
    const calls = [step].flat();
    for (const { id, command } of calls)
      entries.push({
        ...common,
        timestamp,
        parentUuid: entries.at(-1)?.uuid,
        type: 'assistant',
        uuid: `u-${id}`,
        requestId: `req-${index}`,
        message: {
          model: 'claude-opus-5-5',
          id: `msg-${index}`,
          type: 'message',
          role: 'assistant',
          content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }],
          stop_reason: 'tool_use',
        },
      });
    for (const { id, output } of calls)
      entries.push({
        ...common,
        timestamp,
        parentUuid: `u-${id}`,
        type: 'user',
        uuid: `u-result-${id}`,
        message: {
          role: 'user',
          content: [
            {
              tool_use_id: id,
              type: 'tool_result',
              content: output,
              is_error: false,
            },
          ],
        },
        toolUseResult: { stdout: output },
      });
  }
  return entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
}

// The time transcript() gives the step of the call at index.
function stepTime(index: number): string {
  return new Date(START + (index + 1) * 1000).toISOString();
}

// Files one backlog item for each id with its creation time, removes the items
// of removedIds, copies the backlog and the transcript into bronze and refreshes
// every silver dataset from both, in one file, as one elt run. Returns the path
// of the file.
async function refresh(
  folder: string,
  steps: readonly (Bash | readonly Bash[])[],
  createdAtMs: Readonly<Record<number, number>>,
  removedIds: readonly number[] = [],
): Promise<string> {
  const root = join(folder, 'claude');
  const file = join(root, 'projects', '-work', `${SESSION}.jsonl`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, transcript(steps));
  const modified = new Date(Date.now() - 86_400_000);
  await utimes(file, modified, modified);

  const backlog = new BacklogRepository(folder);
  const backlogPath = backlog.databasePath;
  try {
    using items = open(backlogPath);
    for (const [id, at] of Object.entries(createdAtMs)) {
      const item = backlog.create(
        {
          name: 'agent-backlog',
          gitCommonDirectory: '/work/agent-backlog/.git',
        },
        { title: `item ${id}`, kind: 'feature', workType: 'change' },
      );
      items
        .prepare(
          'UPDATE backlog_items SET id = ?, created_at_ms = ? WHERE id = ?',
        )
        .run(Number(id), at, item.id);
    }
    for (const id of removedIds) backlog.remove(id);
  } finally {
    backlog.close();
  }
  const warehousePath = join(folder, 'warehouse.sqlite');
  await refreshSilver({
    root,
    backlogPath,
    path: warehousePath,
  });
  return warehousePath;
}

async function build(
  folder: string,
  steps: readonly (Bash | readonly Bash[])[],
  createdAtMs: Readonly<Record<number, number>> = {},
  removedIds: readonly number[] = [],
) {
  const warehousePath = await refresh(folder, steps, createdAtMs, removedIds);
  using database = open(warehousePath, { readOnly: true });
  return database
    .prepare(
      'SELECT session_id, trajectory_id, search_tool_call_id, pick_tool_call_id, query, flag, item_id, at, shown_rank, shown_count, kept, reason FROM silver_lookups ORDER BY at, pick_tool_call_id',
    )
    .all()
    .map((row) => ({ ...row }));
}

const searchOutput = [
  '┌  agent-backlog',
  '│',
  '│  #9393  datasets: DatasetBuilder waits on #8990',
  '│      agent-backlog · feature · change · open · 2 hours ago',
  '│  #8990  eval-dataset: rebuild the data sourcing as a medallion pipeline',
  '│      agent-backlog · debt · change · ready · 1 day ago',
  '│  #9352  silver: split bronze from the parse',
  '│      agent-backlog · feature · change · done · 2 days ago',
  '└  Done.',
].join('\n');

// The items searchOutput prints, each filed before the search.
const printedItems = {
  8990: START - 3000,
  9352: START - 2000,
  9393: START - 1000,
};

const pickOutput = '◇  #9393 · feature · change · open';

test('a pick after a search pairs with it, at the time of the search', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(
    folder.path,
    [
      {
        id: 'toolu-search',
        command: 'agent-backlog items list -q "release lock"',
        output: searchOutput,
      },
      {
        id: 'toolu-pick',
        command: 'agent-backlog items inspect 9393',
        output: pickOutput,
      },
    ],
    printedItems,
  );

  assert.deepEqual(lookups, [
    {
      session_id: SESSION,
      trajectory_id: SESSION,
      search_tool_call_id: 'toolu-search',
      pick_tool_call_id: 'toolu-pick',
      query: 'release lock',
      flag: 'search',
      item_id: 9393,
      at: stepTime(0),
      shown_rank: 1,
      shown_count: 3,
      kept: 1,
      reason: null,
    },
  ]);
});

test('a list between the search and the pick leaves the pick unpaired', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(folder.path, [
    {
      id: 'toolu-search',
      command: 'agent-backlog items list -q "release lock"',
      output: searchOutput,
    },
    {
      id: 'toolu-list',
      command: 'agent-backlog items list --status open -n 5',
      output: searchOutput,
    },
    {
      id: 'toolu-pick',
      command: 'agent-backlog items inspect 9393',
      output: pickOutput,
    },
  ]);

  assert.deepEqual(lookups, []);
});

test('of two picks after one search, only the first pairs', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(folder.path, [
    {
      id: 'toolu-search',
      command: 'agent-backlog items list -q "release lock"',
      output: searchOutput,
    },
    {
      id: 'toolu-first-pick',
      command: 'agent-backlog items inspect 9393',
      output: pickOutput,
    },
    {
      id: 'toolu-second-pick',
      command: 'agent-backlog items inspect 8990',
      output: '◇  #8990 · debt · change · ready',
    },
  ]);

  assert.deepEqual(
    lookups.map(({ search_tool_call_id, pick_tool_call_id, item_id }) => ({
      search_tool_call_id,
      pick_tool_call_id,
      item_id,
    })),
    [
      {
        search_tool_call_id: 'toolu-search',
        pick_tool_call_id: 'toolu-first-pick',
        item_id: 9393,
      },
    ],
  );
});

test('a pick after two searches pairs with the second', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(folder.path, [
    {
      id: 'toolu-first-search',
      command: 'agent-backlog items list -q "release lock"',
      output: searchOutput,
    },
    {
      id: 'toolu-second-search',
      command: 'agent-backlog items list --similar "medallion pipeline"',
      output: searchOutput,
    },
    {
      id: 'toolu-pick',
      command: 'agent-backlog items inspect 8990',
      output: '◇  #8990 · debt · change · ready',
    },
  ]);

  assert.deepEqual(
    lookups.map(({ search_tool_call_id, query, flag, at }) => ({
      search_tool_call_id,
      query,
      flag,
      at,
    })),
    [
      {
        search_tool_call_id: 'toolu-second-search',
        query: 'medallion pipeline',
        flag: 'similar',
        at: stepTime(1),
      },
    ],
  );
});

test('a pick with no search before it gives no row', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(folder.path, [
    {
      id: 'toolu-pick',
      command: 'agent-backlog items inspect 9393',
      output: pickOutput,
    },
  ]);

  assert.deepEqual(lookups, []);
});

test('a pick in the command line of its search is same_step, though the output printed it', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(
    folder.path,
    [
      {
        id: 'toolu-line',
        command:
          'agent-backlog items list -q "warehouse" && agent-backlog items inspect 8990',
        output: searchOutput,
      },
    ],
    printedItems,
  );

  assert.deepEqual(
    lookups.map(
      ({
        search_tool_call_id,
        pick_tool_call_id,
        kept,
        reason,
        shown_rank,
      }) => ({
        search_tool_call_id,
        pick_tool_call_id,
        kept,
        reason,
        shown_rank,
      }),
    ),
    [
      {
        search_tool_call_id: 'toolu-line',
        pick_tool_call_id: 'toolu-line',
        kept: 0,
        reason: 'same_step',
        shown_rank: 2,
      },
    ],
  );
});

test('a pick of an item the search did not print is not_shown, with no rank', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(
    folder.path,
    [
      {
        id: 'toolu-search',
        command: 'agent-backlog items list -q "release lock"',
        output: searchOutput,
      },
      {
        id: 'toolu-pick',
        command: 'agent-backlog items inspect 1234',
        output: '◇  #1234 · bug · change · open',
      },
    ],
    { ...printedItems, 1234: START - 4000 },
  );

  assert.deepEqual(
    lookups.map(({ item_id, kept, reason, shown_rank, shown_count }) => ({
      item_id,
      kept,
      reason,
      shown_rank,
      shown_count,
    })),
    [
      {
        item_id: 1234,
        kept: 0,
        reason: 'not_shown',
        shown_rank: null,
        shown_count: 3,
      },
    ],
  );
});

test('shown_rank is the place of the picked item in the printed results', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(
    folder.path,
    [
      {
        id: 'toolu-search',
        command: 'agent-backlog items list -q "silver"',
        output: searchOutput,
      },
      {
        id: 'toolu-pick',
        command: 'agent-backlog items inspect 9352',
        output: '◇  #9352 · feature · change · done',
      },
    ],
    printedItems,
  );

  assert.deepEqual(
    lookups.map(({ item_id, kept, reason, shown_rank, shown_count }) => ({
      item_id,
      kept,
      reason,
      shown_rank,
      shown_count,
    })),
    [{ item_id: 9352, kept: 1, reason: null, shown_rank: 3, shown_count: 3 }],
  );
});

test('a pick made in parallel with its search is same_step, though the output printed it', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(
    folder.path,
    [
      [
        {
          id: 'toolu-1-search',
          command: 'agent-backlog items list -q "warehouse"',
          output: searchOutput,
        },
        {
          id: 'toolu-2-pick',
          command: 'agent-backlog items inspect 8990',
          output: '◇  #8990 · debt · change · ready',
        },
      ],
    ],
    printedItems,
  );

  assert.deepEqual(
    lookups.map(({ search_tool_call_id, pick_tool_call_id, kept, reason }) => ({
      search_tool_call_id,
      pick_tool_call_id,
      kept,
      reason,
    })),
    [
      {
        search_tool_call_id: 'toolu-1-search',
        pick_tool_call_id: 'toolu-2-pick',
        kept: 0,
        reason: 'same_step',
      },
    ],
  );
});

test('a pick of an item the command line of the search filed is not_shown', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(
    folder.path,
    [
      {
        id: 'toolu-search',
        command:
          'agent-backlog items list -q "SC2164" && agent-backlog items create --title "SC2164"',
        output: '#1',
      },
      {
        id: 'toolu-pick',
        command: 'agent-backlog items inspect 1',
        output: '◇  #1 · feature · change · open',
      },
    ],
    { 1: Date.parse(stepTime(0)) + 500 },
  );

  assert.deepEqual(
    lookups.map(({ item_id, kept, reason, shown_rank, shown_count }) => ({
      item_id,
      kept,
      reason,
      shown_rank,
      shown_count,
    })),
    [
      {
        item_id: 1,
        kept: 0,
        reason: 'not_shown',
        shown_rank: null,
        shown_count: 0,
      },
    ],
  );
});

test('the rank and the count of the results close up over an item the command line filed', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(
    folder.path,
    [
      {
        id: 'toolu-search',
        command:
          'agent-backlog items create --title "new" && agent-backlog items list -q "item"',
        output: ['#3', '│  #1  item 1', '│  #2  item 2'].join('\n'),
      },
      {
        id: 'toolu-pick',
        command: 'agent-backlog items inspect 2',
        output: '◇  #2 · feature · change · open',
      },
    ],
    { 1: START - 2000, 2: START - 1000, 3: Date.parse(stepTime(0)) + 500 },
  );

  assert.deepEqual(
    lookups.map(({ item_id, kept, reason, shown_rank, shown_count }) => ({
      item_id,
      kept,
      reason,
      shown_rank,
      shown_count,
    })),
    [{ item_id: 2, kept: 1, reason: null, shown_rank: 2, shown_count: 2 }],
  );
});

test('a pick of an item filed after the search is answer_missing, since the printed id was given to a newer item', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(
    folder.path,
    [
      {
        id: 'toolu-search',
        command: 'agent-backlog items list -q "item"',
        output: '│  #1  item 1',
      },
      {
        id: 'toolu-pick',
        command: 'agent-backlog items inspect 1',
        output: '◇  #1 · feature · change · open',
      },
    ],
    { 1: Date.parse(stepTime(0)) + 60_000 },
  );

  assert.deepEqual(
    lookups.map(({ item_id, kept, reason, shown_rank, shown_count }) => ({
      item_id,
      kept,
      reason,
      shown_rank,
      shown_count,
    })),
    [
      {
        item_id: 1,
        kept: 0,
        reason: 'answer_missing',
        shown_rank: 1,
        shown_count: 1,
      },
    ],
  );
});

test('a pick of an item removed from the backlog is answer_missing', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(
    folder.path,
    [
      {
        id: 'toolu-search',
        command: 'agent-backlog items list -q "release lock"',
        output: searchOutput,
      },
      {
        id: 'toolu-pick',
        command: 'agent-backlog items inspect 9393',
        output: pickOutput,
      },
    ],
    printedItems,
    [9393],
  );

  assert.deepEqual(
    lookups.map(({ item_id, kept, reason, shown_rank }) => ({
      item_id,
      kept,
      reason,
      shown_rank,
    })),
    [{ item_id: 9393, kept: 0, reason: 'answer_missing', shown_rank: 1 }],
  );
});

test('a pick of a missing item takes same_step first, then not_shown', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(folder.path, [
    {
      id: 'toolu-line',
      command:
        'agent-backlog items list -q "warehouse" && agent-backlog items inspect 1234',
      output: searchOutput,
    },
    {
      id: 'toolu-search',
      command: 'agent-backlog items list -q "release lock"',
      output: searchOutput,
    },
    {
      id: 'toolu-pick',
      command: 'agent-backlog items inspect 1234',
      output: '◇  #1234 · bug · change · open',
    },
  ]);

  assert.deepEqual(
    lookups.map(({ pick_tool_call_id, kept, reason }) => ({
      pick_tool_call_id,
      kept,
      reason,
    })),
    [
      { pick_tool_call_id: 'toolu-line', kept: 0, reason: 'same_step' },
      { pick_tool_call_id: 'toolu-pick', kept: 0, reason: 'not_shown' },
    ],
  );
});

test('a create between the search and the pick leaves them paired', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(
    folder.path,
    [
      {
        id: 'toolu-search',
        command: 'agent-backlog items list -q "release lock"',
        output: searchOutput,
      },
      {
        id: 'toolu-create',
        command: 'agent-backlog items create --title "release lock"',
        output: '#1',
      },
      {
        id: 'toolu-pick',
        command: 'agent-backlog items inspect 9393',
        output: pickOutput,
      },
    ],
    printedItems,
  );

  assert.deepEqual(
    lookups.map(({ search_tool_call_id, pick_tool_call_id, kept, reason }) => ({
      search_tool_call_id,
      pick_tool_call_id,
      kept,
      reason,
    })),
    [
      {
        search_tool_call_id: 'toolu-search',
        pick_tool_call_id: 'toolu-pick',
        kept: 1,
        reason: null,
      },
    ],
  );
});

test('a command line of two creates gives one created item for each item it filed', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const path = await refresh(
    folder.path,
    [
      {
        id: 'toolu-create',
        command:
          'agent-backlog items list --status open && agent-backlog items create --title "two" && agent-backlog items create --title "three"',
        output: ['│  #1  item 1', '#2', '#3'].join('\n'),
      },
    ],
    {
      1: START - 1000,
      2: Date.parse(stepTime(0)),
      3: Date.parse(stepTime(0)) + 500,
    },
  );

  using database = open(path, { readOnly: true });
  const created = database
    .prepare(
      'SELECT session_id, trajectory_id, tool_call_id, timestamp, item_id FROM silver_created_items ORDER BY item_id',
    )
    .all()
    .map((row) => ({ ...row }));
  const line = {
    session_id: SESSION,
    trajectory_id: SESSION,
    tool_call_id: 'toolu-create',
    timestamp: stepTime(0),
  };
  assert.deepEqual(created, [
    { ...line, item_id: 2 },
    { ...line, item_id: 3 },
  ]);
});
