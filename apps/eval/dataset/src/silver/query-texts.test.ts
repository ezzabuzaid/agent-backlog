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

const FIRST = '7f1c2a90-0000-4000-8000-0000000000d1';
const SECOND = '7f1c2a90-0000-4000-8000-0000000000d2';
const START = Date.parse('2026-12-18T09:00:00.000Z');

type Bash = {
  readonly id: string;
  readonly command: string;
  readonly output: string;
};

// Copied from transcript() of lookups.test.ts; this copy takes the session,
// so a test can write two.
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
  const rows = (sql: string) =>
    database
      .prepare(sql)
      .all()
      .map((row) => ({ ...row }));
  return {
    lookups: rows(
      'SELECT session_id, pick_tool_call_id, pick_seq, query FROM silver_lookups ORDER BY session_id, pick_seq',
    ),
    texts: rows(
      'SELECT session_id, pick_tool_call_id, pick_seq, normalized_text FROM silver_query_texts ORDER BY session_id, pick_seq',
    ),
  };
}

const searchOutput = [
  '┌  agent-backlog',
  '│',
  '│  #9393  datasets: DatasetBuilder waits on #8990',
  '│      agent-backlog · feature · change · open · 2 hours ago',
  '└  Done.',
].join('\n');

const pickOutput = '◇  #9393 · feature · change · open';

function lookup(query: string): readonly Bash[] {
  return [
    {
      id: 'toolu-search',
      command: `agent-backlog items list -q "${query}"`,
      output: searchOutput,
    },
    {
      id: 'toolu-pick',
      command: 'agent-backlog items inspect 9393',
      output: pickOutput,
    },
  ];
}

test('a query that differs only in case and whitespace normalizes to the same text', async () => {
  await using folder = await new TemporaryFiles().directory('query-texts-');

  const { texts } = await build(folder.path, {
    [FIRST]: lookup(' Flaky  Push '),
    [SECOND]: lookup('flaky push'),
  });

  assert.deepEqual(texts, [
    {
      session_id: FIRST,
      pick_tool_call_id: 'toolu-pick',
      pick_seq: 0,
      normalized_text: 'flaky push',
    },
    {
      session_id: SECOND,
      pick_tool_call_id: 'toolu-pick',
      pick_seq: 0,
      normalized_text: 'flaky push',
    },
  ]);
});

test('a decomposed accent normalizes to the text of its composed form', async () => {
  await using folder = await new TemporaryFiles().directory('query-texts-');

  const { texts } = await build(folder.path, {
    [FIRST]: lookup('Re\u0301sume\u0301 import'),
    [SECOND]: lookup('r\u00e9sum\u00e9 import'),
  });

  assert.deepEqual(
    texts.map(({ normalized_text }) => normalized_text),
    ['r\u00e9sum\u00e9 import', 'r\u00e9sum\u00e9 import'],
  );
});

test('two lookups in one command line each keep their own query text', async () => {
  await using folder = await new TemporaryFiles().directory('query-texts-');

  const { lookups, texts } = await build(folder.path, {
    [FIRST]: [
      {
        id: 'toolu-line',
        command:
          'agent-backlog items list -q "Flaky Push" && agent-backlog items inspect 9393 && agent-backlog items list -q "Release Lock" && agent-backlog items inspect 8990',
        output: searchOutput,
      },
    ],
  });

  assert.deepEqual(lookups, [
    {
      session_id: FIRST,
      pick_tool_call_id: 'toolu-line',
      pick_seq: 1,
      query: 'Flaky Push',
    },
    {
      session_id: FIRST,
      pick_tool_call_id: 'toolu-line',
      pick_seq: 3,
      query: 'Release Lock',
    },
  ]);
  assert.deepEqual(texts, [
    {
      session_id: FIRST,
      pick_tool_call_id: 'toolu-line',
      pick_seq: 1,
      normalized_text: 'flaky push',
    },
    {
      session_id: FIRST,
      pick_tool_call_id: 'toolu-line',
      pick_seq: 3,
      normalized_text: 'release lock',
    },
  ]);
});
