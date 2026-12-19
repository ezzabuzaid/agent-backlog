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

const FIRST = '7f1c2a90-0000-4000-8000-0000000000e1';
const SECOND = '7f1c2a90-0000-4000-8000-0000000000e2';
const START = Date.parse('2026-12-18T09:00:00.000Z');

type Bash = {
  readonly id: string;
  readonly command: string;
  readonly output: string;
};

// Copied from transcript() of query-texts.test.ts, unchanged.
function transcript(session: string, calls: readonly Bash[]): string {
  const common = {
    isSidechain: false,
    userType: 'external',
    entrypoint: 'cli',
    cwd: '/work',
    sessionId: session,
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

// Copied from build() of query-texts.test.ts; this copy reads the groups.
// Writes each session's transcript into a bronze file and refreshes every
// silver dataset from it into a warehouse file, as one elt run.
async function build(
  folder: string,
  sessions: Readonly<Record<string, readonly Bash[]>>,
) {
  const root = join(folder, 'claude');
  const modified = new Date(Date.now() - 86_400_000);
  for (const [session, calls] of Object.entries(sessions)) {
    const file = join(root, 'projects', '-work', `${session}.jsonl`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, transcript(session, calls));
    await utimes(file, modified, modified);
  }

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
      'SELECT query_id, group_key FROM silver_query_groups ORDER BY query_id',
    )
    .all()
    .map((row) => ({ ...row }));
}

const searchOutput = [
  '┌  agent-backlog',
  '│',
  '│  #9393  datasets: DatasetBuilder waits on #8990',
  '│      agent-backlog · feature · change · open · 2 hours ago',
  '└  Done.',
].join('\n');

// A search of each query, each followed by a pick of its first result.
function lookups(...queries: readonly string[]): readonly Bash[] {
  return queries.flatMap((query, index) => [
    {
      id: `toolu-search-${index}`,
      command: `agent-backlog items list -q "${query}"`,
      output: searchOutput,
    },
    {
      id: `toolu-pick-${index}`,
      command: 'agent-backlog items inspect 9393',
      output: '◇  #9393 · feature · change · open',
    },
  ]);
}

test('two texts searched in one session share a group, keyed by the smaller text', async () => {
  await using folder = await new TemporaryFiles().directory('query-groups-');

  const groups = await build(folder.path, {
    [FIRST]: lookups('release lock', 'Flaky  Push'),
  });

  assert.deepEqual(groups, [
    { query_id: 'flaky push', group_key: 'flaky push' },
    { query_id: 'release lock', group_key: 'flaky push' },
  ]);
});

test('a text searched in two sessions joins the texts of both into one group', async () => {
  await using folder = await new TemporaryFiles().directory('query-groups-');

  const groups = await build(folder.path, {
    [FIRST]: lookups('beta', 'alpha'),
    [SECOND]: lookups('gamma', 'beta'),
  });

  assert.deepEqual(groups, [
    { query_id: 'alpha', group_key: 'alpha' },
    { query_id: 'beta', group_key: 'alpha' },
    { query_id: 'gamma', group_key: 'alpha' },
  ]);
});

test('texts that share no session stay in groups of their own', async () => {
  await using folder = await new TemporaryFiles().directory('query-groups-');

  const groups = await build(folder.path, {
    [FIRST]: lookups('release lock'),
    [SECOND]: lookups('flaky push'),
  });

  assert.deepEqual(groups, [
    { query_id: 'flaky push', group_key: 'flaky push' },
    { query_id: 'release lock', group_key: 'release lock' },
  ]);
});
