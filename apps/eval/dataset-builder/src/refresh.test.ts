import assert from 'node:assert/strict';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { runRefresh } from './testing/run-refresh.ts';

const SESSION = '7f1c2a90-0000-4000-8000-0000000000d4';

type Bash = {
  readonly id: string;
  readonly command: string;
  readonly output: string;
};

// Copied from transcript() of backlog-calls.test.ts, which five tests of this
// project and coding-agent-sessions copy too; this copy writes one session.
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

test('each silver dataset is counted with the rows the refresh made', async () => {
  await using folder = await new TemporaryFiles().directory('refresh-');
  const file = join(
    folder.path,
    '.claude',
    'projects',
    '-work',
    `${SESSION}.jsonl`,
  );
  await mkdir(dirname(file), { recursive: true });
  await writeFile(
    file,
    transcript([
      {
        id: 'toolu-read',
        command: 'cat agent-backlog/README.md',
        output: '# agent-backlog',
      },
      {
        id: 'toolu-search',
        command: 'agent-backlog items list -q "release lock"',
        output: [
          '┌  agent-backlog',
          '│',
          '│  #9393  datasets: DatasetBuilder waits on #8990',
          '│      agent-backlog · feature · change · open · 2 hours ago',
          '└  Done.',
        ].join('\n'),
      },
      {
        id: 'toolu-pick',
        command: 'agent-backlog items inspect 9393',
        output: '◇  #9393 · feature · change · open',
      },
    ]),
  );
  const modified = new Date(Date.now() - 86_400_000);
  await utimes(file, modified, modified);

  const backlog = new BacklogRepository(join(folder.path, '.agent-backlog'));
  try {
    const item = backlog.create(
      { name: 'agent-backlog', gitCommonDirectory: '/work/agent-backlog/.git' },
      { title: 'DatasetBuilder', kind: 'feature', workType: 'change' },
    );
    using items = open(backlog.databasePath);
    items
      .prepare(
        'UPDATE backlog_items SET id = ?, created_at_ms = ? WHERE id = ?',
      )
      .run(9393, Date.parse('2026-12-19T08:00:00.000Z'), item.id);
  } finally {
    backlog.close();
  }

  const lines = await runRefresh(folder.path);

  assert.deepEqual(lines.slice(6, 17), [
    'silver_backlog_calls: 3 rows, 2 parts (2 computed, 1 empty, 0 failed)',
    'silver_backlog_items: 1 rows',
    'silver_created_items: 0 rows',
    'silver_lookups: 1 rows',
    'silver_search_calls: 1 rows',
    'silver_searches: 1 rows (1 computed, 0 empty, 0 failed)',
    'silver_query_groups: 1 rows',
    'silver_duplicate_notes: 1 rows (1 computed, 0 empty, 0 failed)',
    'silver_duplicate_pairs: 0 rows',
    'silver_duplicate_groups: 0 rows',
    'silver_lookup_facts: 1 rows',
  ]);
});

test('the refresh copies the backlog into bronze in the same run', async () => {
  await using folder = await new TemporaryFiles().directory('refresh-');
  await mkdir(join(folder.path, '.claude', 'projects'), { recursive: true });
  const backlog = new BacklogRepository(join(folder.path, '.agent-backlog'));
  try {
    backlog.create(
      { name: 'agent-backlog', gitCommonDirectory: '/work/agent-backlog/.git' },
      { title: 'Search the backlog', kind: 'feature', workType: 'change' },
    );
  } finally {
    backlog.close();
  }

  await runRefresh(folder.path);

  using database = open(join(folder.path, 'output/warehouse.sqlite'), {
    readOnly: true,
  });
  assert.deepEqual(
    database
      .prepare('SELECT id, version, title FROM backlog_items')
      .all()
      .map((row) => ({ ...row })),
    [{ id: 1, version: 1, title: 'Search the backlog' }],
  );
});
