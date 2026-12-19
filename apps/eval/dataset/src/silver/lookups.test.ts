import assert from 'node:assert/strict';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { type DerivedDataset, Pipeline } from '@eltjs/elt';
import { SQLiteSyncHistory, type SQLiteTable, View } from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';
import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { openBronze } from '../bronze/bronze.ts';
import { openDestination } from '../destination.ts';
import { silver } from './silver.ts';

const SESSION = '7f1c2a90-0000-4000-8000-0000000000c2';
const START = Date.parse('2026-12-18T09:00:00.000Z');

type Bash = {
  readonly id: string;
  readonly command: string;
  readonly output: string;
};

// Copied from transcript() of backlog-calls.test.ts; this copy writes each
// step one second after the one before it, so a row shows which step's time
// it took.
function transcript(calls: readonly Bash[]): string {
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
  for (const [index, { id, command, output }] of calls.entries()) {
    const timestamp = new Date(START + (index + 1) * 1000).toISOString();
    entries.push(
      {
        ...common,
        timestamp,
        parentUuid: entries.at(-1)?.uuid,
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
      },
    );
  }
  return entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
}

// The time transcript() gives the step of the call at index.
function stepTime(index: number): string {
  return new Date(START + (index + 1) * 1000).toISOString();
}

// Copies the transcript into a bronze file and refreshes every silver dataset
// from it into a warehouse file, as one elt run.
async function build(folder: string, calls: readonly Bash[]) {
  const root = join(folder, 'claude');
  const file = join(root, 'projects', '-work', `${SESSION}.jsonl`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, transcript(calls));
  const modified = new Date(Date.now() - 86_400_000);
  await utimes(file, modified, modified);

  const bronze = await openBronze({
    root,
    path: join(folder, 'raw', 'bronze.sqlite'),
  });
  const toolCalls =
    bronze.tables.get('tool_calls') ?? assert.fail('bronze has no tool_calls');
  const into = await openDestination(join(folder, 'warehouse.sqlite'));
  const declared = new Map<string, DerivedDataset<SQLiteTable>>();
  for (const declare of silver) {
    const dataset = declare({
      ref: (name) => {
        if (name === toolCalls.name) return toolCalls;
        const earlier = declared.get(name);
        return earlier instanceof View ? earlier : into.table(name);
      },
      into,
    });
    declared.set(dataset.name, dataset);
  }
  await new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [bronze.connection],
    derived: [...declared.values()],
    admission: new SemaphoreSlim(1),
  }).run();

  using database = open(into.path, { readOnly: true });
  return database
    .prepare(
      'SELECT session_id, trajectory_id, search_tool_call_id, pick_tool_call_id, query, flag, item_id, at, seen, shown_rank, shown_count FROM silver_lookups ORDER BY at, pick_tool_call_id',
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

const pickOutput = '◇  #9393 · feature · change · open';

test('a pick after a search pairs with it, at the time of the search', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(folder.path, [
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
  ]);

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
      seen: 'shown',
      shown_rank: 1,
      shown_count: 3,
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

test('a pick in the command line of its search is a sameLine pick, though the output printed it', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(folder.path, [
    {
      id: 'toolu-line',
      command:
        'agent-backlog items list -q "warehouse" && agent-backlog items inspect 8990',
      output: searchOutput,
    },
  ]);

  assert.deepEqual(
    lookups.map(
      ({ search_tool_call_id, pick_tool_call_id, seen, shown_rank }) => ({
        search_tool_call_id,
        pick_tool_call_id,
        seen,
        shown_rank,
      }),
    ),
    [
      {
        search_tool_call_id: 'toolu-line',
        pick_tool_call_id: 'toolu-line',
        seen: 'sameLine',
        shown_rank: 2,
      },
    ],
  );
});

test('a pick of an item the search did not print is unshown, with no rank', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(folder.path, [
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
    lookups.map(({ item_id, seen, shown_rank, shown_count }) => ({
      item_id,
      seen,
      shown_rank,
      shown_count,
    })),
    [{ item_id: 1234, seen: 'unshown', shown_rank: null, shown_count: 3 }],
  );
});

test('shown_rank is the place of the picked item in the printed results', async () => {
  await using folder = await new TemporaryFiles().directory('lookups-');

  const lookups = await build(folder.path, [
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
  ]);

  assert.deepEqual(
    lookups.map(({ item_id, seen, shown_rank, shown_count }) => ({
      item_id,
      seen,
      shown_rank,
      shown_count,
    })),
    [{ item_id: 9352, seen: 'shown', shown_rank: 3, shown_count: 3 }],
  );
});
