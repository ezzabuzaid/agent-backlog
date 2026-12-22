import assert from 'node:assert/strict';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { refreshSilver } from './refresh.ts';

const FIRST = '7f1c2a90-0000-4000-8000-0000000000d1';
const SECOND = '7f1c2a90-0000-4000-8000-0000000000d2';
const START = Date.parse('2026-12-18T09:00:00.000Z');
const HOUR = 3_600_000;

type Bash = {
  readonly id: string;
  readonly command: string;
  readonly output: string;
};

type Session = {
  readonly id: string;
  readonly start: number;
  readonly calls: readonly Bash[];
};

// Copied from transcript() of lookups.test.ts; this copy takes the session and
// its start, so a test can write two and choose which one started first.
function transcript({ id: session, start, calls }: Session): string {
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
      timestamp: new Date(start).toISOString(),
      parentUuid: null,
      type: 'user',
      uuid: 'u-typed',
      message: { role: 'user', content: 'find the item' },
      origin: { kind: 'human' },
      promptSource: 'typed',
    },
  ];
  for (const [index, { id, command, output }] of calls.entries()) {
    const timestamp = new Date(start + (index + 1) * 1000).toISOString();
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

// Writes each session's transcript into bronze and refreshes every silver
// dataset from it, in one file, as one elt run. A second build in one folder
// adds its sessions to those of the first.
async function build(folder: string, sessions: readonly Session[]) {
  const root = join(folder, 'claude');
  const modified = new Date(Date.now() - 86_400_000);
  for (const session of sessions) {
    const file = join(root, 'projects', '-work', `${session.id}.jsonl`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, transcript(session));
    await utimes(file, modified, modified);
  }

  const backlog = new BacklogRepository(folder);
  const backlogPath = backlog.databasePath;
  backlog.close();
  const warehousePath = join(folder, 'warehouse.sqlite');
  await refreshSilver({ root, backlogPath, path: warehousePath });

  using database = open(warehousePath, { readOnly: true });
  return database
    .prepare(
      `SELECT search_id, session_id, trajectory_id, tool_call_id, at, flag, query, normalized_text
      FROM silver_searches
      ORDER BY at, tool_call_id, flag, query`,
    )
    .all()
    .map((row) => ({ ...row }));
}

function search(id: string, query: string): Bash {
  return {
    id,
    command: `agent-backlog items list -q "${query}"`,
    output: '└  Done.',
  };
}

test('a search with no pick after it is listed', async () => {
  await using folder = await new TemporaryFiles().directory('searches-');

  const searches = await build(folder.path, [
    { id: FIRST, start: START, calls: [search('toolu-a', 'Release Lock')] },
  ]);

  assert.deepEqual(searches, [
    {
      // From printf '["toolu-a","search","Release Lock"]' | sha256sum
      search_id: 'search-8e3b8fe302a0893a',
      session_id: FIRST,
      trajectory_id: FIRST,
      tool_call_id: 'toolu-a',
      at: '2026-12-18T09:00:01.000Z',
      flag: 'search',
      query: 'Release Lock',
      normalized_text: 'release lock',
    },
  ]);
});

test('two searches in one command line are two searches with two ids', async () => {
  await using folder = await new TemporaryFiles().directory('searches-');

  const searches = await build(folder.path, [
    {
      id: FIRST,
      start: START,
      calls: [
        {
          id: 'toolu-line',
          command:
            'agent-backlog items list -q "flaky push" && agent-backlog items list -q "release lock"',
          output: '└  Done.',
        },
      ],
    },
  ]);

  assert.deepEqual(
    searches.map(({ query }) => query),
    ['flaky push', 'release lock'],
  );
  assert.notEqual(searches[0]?.search_id, searches[1]?.search_id);
});

test('a search that its command line repeats is one search', async () => {
  await using folder = await new TemporaryFiles().directory('searches-');

  const searches = await build(folder.path, [
    {
      id: FIRST,
      start: START,
      calls: [
        {
          id: 'toolu-line',
          command:
            'agent-backlog items list -q "flaky push" --repository elt; agent-backlog items list -q "flaky push" --repository zukhruf',
          output: '└  Done.',
        },
      ],
    },
  ]);

  assert.deepEqual(
    searches.map(({ query }) => query),
    ['flaky push'],
  );
});

test('one text under two flags in one command line is two searches', async () => {
  await using folder = await new TemporaryFiles().directory('searches-');

  const searches = await build(folder.path, [
    {
      id: FIRST,
      start: START,
      calls: [
        {
          id: 'toolu-line',
          command:
            'agent-backlog items list -q "flaky push" && agent-backlog items list --similar "flaky push"',
          output: '└  Done.',
        },
      ],
    },
  ]);

  assert.deepEqual(
    searches.map(({ flag, query }) => ({ flag, query })),
    [
      { flag: 'search', query: 'flaky push' },
      { flag: 'similar', query: 'flaky push' },
    ],
  );
  assert.notEqual(searches[0]?.search_id, searches[1]?.search_id);
});

test('a tool call copied into a second session is one search, of the session that started first', async () => {
  await using folder = await new TemporaryFiles().directory('searches-');
  const copied = search('toolu-copied', 'flaky push');

  const searches = await build(folder.path, [
    { id: FIRST, start: START + HOUR, calls: [copied] },
    { id: SECOND, start: START, calls: [copied] },
  ]);

  assert.deepEqual(
    searches.map(({ session_id, trajectory_id, tool_call_id, at }) => ({
      session_id,
      trajectory_id,
      tool_call_id,
      at,
    })),
    [
      {
        session_id: SECOND,
        trajectory_id: SECOND,
        tool_call_id: 'toolu-copied',
        at: '2026-12-18T09:00:01.000Z',
      },
    ],
  );
});

test('a tool call of two sessions that started together is of the smaller session id', async () => {
  await using folder = await new TemporaryFiles().directory('searches-');
  const copied = search('toolu-copied', 'flaky push');

  const searches = await build(folder.path, [
    {
      id: FIRST,
      start: START,
      calls: [search('toolu-own', 'release lock'), copied],
    },
    { id: SECOND, start: START, calls: [copied] },
  ]);

  assert.deepEqual(
    searches
      .filter(({ tool_call_id }) => tool_call_id === 'toolu-copied')
      .map(({ session_id, trajectory_id, at }) => ({
        session_id,
        trajectory_id,
        at,
      })),
    [
      {
        session_id: FIRST,
        trajectory_id: FIRST,
        at: '2026-12-18T09:00:02.000Z',
      },
    ],
  );
});

test('a search keeps its id when the run is repeated', async () => {
  await using folder = await new TemporaryFiles().directory('searches-');
  const sessions = [
    { id: FIRST, start: START, calls: [search('toolu-a', 'flaky push')] },
  ];

  const first = await build(folder.path, sessions);
  const second = await build(folder.path, sessions);

  assert.equal(first.length, 1);
  assert.deepEqual(second, first);
});

test('a search keeps its id when a later transcript of another session adds a search before it', async () => {
  await using folder = await new TemporaryFiles().directory('searches-');

  const before = await build(folder.path, [
    { id: SECOND, start: START, calls: [search('toolu-b', 'flaky push')] },
  ]);
  const after = await build(folder.path, [
    {
      id: FIRST,
      start: START - HOUR,
      calls: [search('toolu-a', 'release lock')],
    },
  ]);

  assert.deepEqual(
    after.map(({ query }) => query),
    ['release lock', 'flaky push'],
  );
  assert.deepEqual(after.slice(1), before);
});

test('queries that differ only in case and whitespace normalize to the same text', async () => {
  await using folder = await new TemporaryFiles().directory('searches-');

  const searches = await build(folder.path, [
    {
      id: FIRST,
      start: START,
      calls: [
        search('toolu-a', ' Flaky  Push '),
        search('toolu-b', 'flaky push'),
      ],
    },
  ]);

  assert.deepEqual(
    searches.map(({ normalized_text }) => normalized_text),
    ['flaky push', 'flaky push'],
  );
});

test('a decomposed accent normalizes to the text of its composed form', async () => {
  await using folder = await new TemporaryFiles().directory('searches-');

  const searches = await build(folder.path, [
    {
      id: FIRST,
      start: START,
      calls: [
        search('toolu-a', 'Re\u0301sume\u0301 import'),
        search('toolu-b', 'r\u00e9sum\u00e9 import'),
      ],
    },
  ]);

  assert.deepEqual(
    searches.map(({ normalized_text }) => normalized_text),
    ['r\u00e9sum\u00e9 import', 'r\u00e9sum\u00e9 import'],
  );
});
