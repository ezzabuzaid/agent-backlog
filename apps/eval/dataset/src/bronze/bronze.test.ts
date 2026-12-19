import assert from 'node:assert/strict';
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { Pipeline } from '@eltjs/elt';
import { SQLiteSyncHistory } from '@eltjs/elt-sqlite';
import { SemaphoreSlim } from '@zukhruf/async';
import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { extract, openBronze } from './bronze.ts';

const A = '7f1c2a90-0000-4000-8000-0000000000a1';

function backlogOfOneItem(directory: string) {
  const store = new BacklogRepository(directory);
  try {
    store.create(
      { name: 'agent-backlog', gitCommonDirectory: '/work/agent-backlog/.git' },
      { title: 'Search the backlog', kind: 'feature', workType: 'change' },
      [],
      { session: A, action: 'add' },
    );
    return store.databasePath;
  } finally {
    store.close();
  }
}

type Entry = Record<string, unknown>;

const common = (sessionId: string, at: Date) => ({
  parentUuid: null,
  isSidechain: false,
  timestamp: at.toISOString(),
  userType: 'external',
  entrypoint: 'cli',
  cwd: '/work',
  sessionId,
  version: '2.1.332',
});

// A session that runs `agent-backlog items list` and gets its output back.
function backlogSearch(sessionId: string, at: Date): Entry[] {
  return [
    {
      ...common(sessionId, at),
      type: 'user',
      message: { role: 'user', content: 'find the search item' },
      uuid: 'u-typed',
      origin: { kind: 'human' },
      promptSource: 'typed',
    },
    {
      ...common(sessionId, at),
      type: 'assistant',
      uuid: 'u-msg-1',
      requestId: 'req-msg-1',
      message: {
        model: 'claude-opus-5-5',
        id: 'msg-1',
        type: 'message',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu-bash',
            name: 'Bash',
            input: { command: 'agent-backlog items list --search search' },
          },
        ],
        stop_reason: 'tool_use',
      },
    },
    {
      ...common(sessionId, at),
      type: 'user',
      uuid: 'u-result',
      message: {
        role: 'user',
        content: [
          {
            tool_use_id: 'toolu-bash',
            type: 'tool_result',
            content: '#42 Search the backlog',
            is_error: false,
          },
        ],
      },
      toolUseResult: { stdout: '#42 Search the backlog' },
    },
  ];
}

async function transcript(
  root: string,
  id: string,
  entries: Entry[],
  at: Date,
) {
  const path = join(root, 'projects', '-work', `${id}.jsonl`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n',
  );
  await utimes(path, at, at);
}

test('extract copies the transcripts and the backlog into bronze once, and a second run with no new transcript or backlog write writes only the events, which it copies in full', async () => {
  await using dir = await new TemporaryFiles().directory('bronze-');
  const root = join(dir.path, 'claude');
  const path = join(dir.path, 'raw', 'bronze.sqlite');
  const at = new Date(Date.now() - 86_400_000);
  await transcript(root, A, backlogSearch(A, at), at);
  const backlog = backlogOfOneItem(dir.path);

  const first = await extract({ root, path, backlog });
  const second = await extract({ root, path, backlog });

  assert.deepEqual(first, [
    { stream: 'sessions', written: 1, deleted: 0, rows: 1 },
    { stream: 'steps', written: 2, deleted: 0, rows: 2 },
    { stream: 'tool_calls', written: 1, deleted: 0, rows: 1 },
    { stream: 'backlog_items', written: 1, deleted: 0, rows: 1 },
    { stream: 'item_events', written: 1, deleted: 0, rows: 1 },
    { stream: 'backlog_item_tombstones', written: 0, deleted: 0, rows: 0 },
  ]);
  assert.deepEqual(second, [
    { stream: 'sessions', written: 0, deleted: 0, rows: 1 },
    { stream: 'steps', written: 0, deleted: 0, rows: 2 },
    { stream: 'tool_calls', written: 0, deleted: 0, rows: 1 },
    { stream: 'backlog_items', written: 0, deleted: 0, rows: 1 },
    { stream: 'item_events', written: 1, deleted: 0, rows: 1 },
    { stream: 'backlog_item_tombstones', written: 0, deleted: 0, rows: 0 },
  ]);
  using database = open(path, { readOnly: true });
  assert.deepEqual(
    database
      .prepare('select session_id, tool, arguments, result from tool_calls')
      .all()
      .map((row) => ({ ...row })),
    [
      {
        session_id: A,
        tool: 'Bash',
        arguments: JSON.stringify({
          command: 'agent-backlog items list --search search',
        }),
        result: '#42 Search the backlog',
      },
    ],
  );
});

test('a transcript removed from Claude Code keeps its rows in bronze', async () => {
  await using dir = await new TemporaryFiles().directory('bronze-');
  const root = join(dir.path, 'claude');
  const path = join(dir.path, 'raw', 'bronze.sqlite');
  const at = new Date(Date.now() - 86_400_000);
  await transcript(root, A, backlogSearch(A, at), at);
  const backlog = backlogOfOneItem(dir.path);
  await extract({ root, path, backlog });

  await rm(join(root, 'projects', '-work', `${A}.jsonl`));
  const after = await extract({ root, path, backlog });

  assert.deepEqual(after, [
    { stream: 'sessions', written: 0, deleted: 0, rows: 1 },
    { stream: 'steps', written: 0, deleted: 0, rows: 2 },
    { stream: 'tool_calls', written: 0, deleted: 0, rows: 1 },
    { stream: 'backlog_items', written: 0, deleted: 0, rows: 1 },
    { stream: 'item_events', written: 1, deleted: 0, rows: 1 },
    { stream: 'backlog_item_tombstones', written: 0, deleted: 0, rows: 0 },
  ]);
});

test('openBronze names each table by its stream, and its connections run as a pipeline fill them with the rows extract counts', async () => {
  await using dir = await new TemporaryFiles().directory('bronze-');
  const root = join(dir.path, 'claude');
  const at = new Date(Date.now() - 86_400_000);
  await transcript(root, A, backlogSearch(A, at), at);
  const path = join(dir.path, 'raw', 'bronze.sqlite');
  const backlog = backlogOfOneItem(dir.path);
  const bronze = await openBronze({ root, path, backlog });

  const results = await new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [bronze.connection, bronze.backlog],
    admission: new SemaphoreSlim(1),
  }).run();

  using database = open(path, { readOnly: true });
  assert.deepEqual(
    [...bronze.tables].map(([stream, table]) => ({
      stream,
      written: results.find(({ copy }) => copy.to === table)?.count,
      rows: database.prepare(`select count(*) as n from "${table.name}"`).get()
        ?.n,
    })),
    [
      { stream: 'sessions', written: 1, rows: 1 },
      { stream: 'steps', written: 2, rows: 2 },
      { stream: 'tool_calls', written: 1, rows: 1 },
      { stream: 'backlog_items', written: 1, rows: 1 },
      { stream: 'item_events', written: 1, rows: 1 },
      { stream: 'backlog_item_tombstones', written: 0, rows: 0 },
    ],
  );
});
