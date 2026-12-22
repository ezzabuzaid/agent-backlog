import assert from 'node:assert/strict';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { runRefresh } from '../../testing/run-refresh.ts';

const SESSION = '7f1c2a90-0000-4000-8000-0000000000d4';

type Bash = {
  readonly id: string;
  readonly command: string;
  readonly output: string;
};

// Copied from transcript() of refresh.test.ts, unchanged; a fix goes to both.
function transcript(calls: readonly Bash[]): string {
  const common = {
    isSidechain: false,
    userType: 'external',
    entrypoint: 'cli',
    cwd: '/work',
    sessionId: SESSION,
    version: '2.1.332',
    timestamp: '2026-12-19T09:00:00.000Z',
  };
  const entries: Record<string, unknown>[] = [
    {
      ...common,
      parentUuid: null,
      type: 'user',
      uuid: 'u-typed',
      message: { role: 'user', content: 'find the item' },
      origin: { kind: 'human' },
      promptSource: 'typed',
    },
  ];
  for (const { id, command, output } of calls)
    entries.push(
      {
        ...common,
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
  return entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
}

test('a keyword search and a similar search are each a query of their own table, and each item is a document', async () => {
  await using folder = await new TemporaryFiles().directory('gold-');
  const file = join(folder.path, '.claude/projects/-work', `${SESSION}.jsonl`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(
    file,
    transcript([
      {
        id: 'toolu-keyword',
        command: 'agent-backlog items list -q "Release  lock"',
        output: '└  Done.',
      },
      {
        id: 'toolu-similar',
        command: 'agent-backlog items list --similar "sessions are lost"',
        output: '└  Done.',
      },
    ]),
  );
  const modified = new Date(Date.now() - 86_400_000);
  await utimes(file, modified, modified);
  const store = new BacklogRepository(join(folder.path, '.agent-backlog'));
  try {
    store.create(
      { name: 'agent-backlog', gitCommonDirectory: '/work/agent-backlog/.git' },
      {
        title: 'Lock the release',
        description: 'Closed: duplicate of #2',
        kind: 'feature',
        workType: 'change',
      },
    );
  } finally {
    store.close();
  }

  await runRefresh(folder.path);

  using database = open(join(folder.path, 'output/warehouse.sqlite'), {
    readOnly: true,
  });
  const rows = (sql: string) =>
    database
      .prepare(sql)
      .all()
      .map((row) => ({ ...row }));
  const searchId = (toolCall: string) =>
    database
      .prepare('SELECT search_id FROM silver_searches WHERE tool_call_id = ?')
      .get(toolCall)?.['search_id'];
  assert.deepEqual(rows('SELECT * FROM gold_search_keyword_queries'), [
    {
      _id: searchId('toolu-keyword'),
      text: 'Release  lock',
      at: '2026-12-19T09:00:00.000Z',
      kept: 1,
      reason: null,
      project: 'work',
      automated: 0,
    },
  ]);
  assert.deepEqual(rows('SELECT * FROM gold_search_similar_queries'), [
    {
      _id: searchId('toolu-similar'),
      text: 'sessions are lost',
      at: '2026-12-19T09:00:00.000Z',
      kept: 1,
      reason: null,
      project: 'work',
      automated: 0,
    },
  ]);
  assert.deepEqual(rows('SELECT * FROM gold_search_corpus'), [
    {
      _id: '1',
      title: 'Lock the release',
      text: 'Closed: duplicate of #2',
    },
  ]);
});
