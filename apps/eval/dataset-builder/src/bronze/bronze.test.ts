import assert from 'node:assert/strict';
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { runRefresh } from '../testing/run-refresh.ts';

const A = '7f1c2a90-0000-4000-8000-0000000000a1';

function backlogOfOneItem(home: string) {
  const store = new BacklogRepository(join(home, '.agent-backlog'));
  try {
    store.create(
      { name: 'agent-backlog', gitCommonDirectory: '/work/agent-backlog/.git' },
      { title: 'Search the backlog', kind: 'feature', workType: 'change' },
      [],
      { session: A, action: 'add' },
    );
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
  home: string,
  id: string,
  entries: Entry[],
  at: Date,
) {
  const path = join(home, '.claude', 'projects', '-work', `${id}.jsonl`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n',
  );
  await utimes(path, at, at);
}

test('a run copies the transcripts and the backlog into bronze once, and a second run with no new transcript or backlog write writes only the events, which it copies in full', async () => {
  await using dir = await new TemporaryFiles().directory('bronze-');
  const at = new Date(Date.now() - 86_400_000);
  await transcript(dir.path, A, backlogSearch(A, at), at);
  backlogOfOneItem(dir.path);

  const first = await runRefresh(dir.path);
  const second = await runRefresh(dir.path);

  assert.deepEqual(first.slice(0, 6), [
    'sessions: 1 rows (1 written, 0 deleted)',
    'steps: 2 rows (2 written, 0 deleted)',
    'tool_calls: 1 rows (1 written, 0 deleted)',
    'backlog_items: 1 rows (1 written, 0 deleted)',
    'item_events: 1 rows (1 written, 0 deleted)',
    'backlog_item_tombstones: 0 rows (0 written, 0 deleted)',
  ]);
  assert.deepEqual(second.slice(0, 6), [
    'sessions: 1 rows (0 written, 0 deleted)',
    'steps: 2 rows (0 written, 0 deleted)',
    'tool_calls: 1 rows (0 written, 0 deleted)',
    'backlog_items: 1 rows (0 written, 0 deleted)',
    'item_events: 1 rows (1 written, 0 deleted)',
    'backlog_item_tombstones: 0 rows (0 written, 0 deleted)',
  ]);
  using database = open(join(dir.path, 'output/warehouse.sqlite'), {
    readOnly: true,
  });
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
  const at = new Date(Date.now() - 86_400_000);
  await transcript(dir.path, A, backlogSearch(A, at), at);
  backlogOfOneItem(dir.path);
  await runRefresh(dir.path);

  await rm(join(dir.path, '.claude', 'projects', '-work', `${A}.jsonl`));
  const after = await runRefresh(dir.path);

  assert.deepEqual(after.slice(0, 6), [
    'sessions: 1 rows (0 written, 0 deleted)',
    'steps: 2 rows (0 written, 0 deleted)',
    'tool_calls: 1 rows (0 written, 0 deleted)',
    'backlog_items: 1 rows (0 written, 0 deleted)',
    'item_events: 1 rows (1 written, 0 deleted)',
    'backlog_item_tombstones: 0 rows (0 written, 0 deleted)',
  ]);
});
