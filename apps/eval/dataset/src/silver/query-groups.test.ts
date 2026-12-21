import assert from 'node:assert/strict';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { refreshSilver } from './refresh.ts';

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
// Files item 9393 before the sessions start, copies the backlog and each
// session's transcript into bronze and refreshes every silver dataset from
// them, in one file, as one elt run.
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

  const backlog = new BacklogRepository(folder);
  const backlogPath = backlog.databasePath;
  try {
    const item = backlog.create(
      { name: 'agent-backlog', gitCommonDirectory: '/work/agent-backlog/.git' },
      { title: 'item 9393', kind: 'feature', workType: 'change' },
    );
    using items = open(backlogPath);
    items
      .prepare(
        'UPDATE backlog_items SET id = ?, created_at_ms = ? WHERE id = ?',
      )
      .run(9393, START - 1000, item.id);
  } finally {
    backlog.close();
  }
  const warehousePath = join(folder, 'warehouse.sqlite');
  await refreshSilver({
    root,
    backlogPath,
    path: warehousePath,
  });

  using database = open(warehousePath, { readOnly: true });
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

test('a query whose only lookup is not_shown has no group and links no others', async () => {
  await using folder = await new TemporaryFiles().directory('query-groups-');
  const unshown: readonly Bash[] = [
    {
      id: 'toolu-unshown-search',
      command: 'agent-backlog items list -q "bridge"',
      output: searchOutput,
    },
    {
      id: 'toolu-unshown-pick',
      command: 'agent-backlog items inspect 1234',
      output: '◇  #1234 · bug · change · open',
    },
  ];

  const groups = await build(folder.path, {
    [FIRST]: [...lookups('alpha'), ...unshown],
    [SECOND]: [...lookups('beta'), ...unshown],
  });

  assert.deepEqual(groups, [
    { query_id: 'alpha', group_key: 'alpha' },
    { query_id: 'beta', group_key: 'beta' },
  ]);
});

test('a query whose only lookup is answer_missing has no group and links no others', async () => {
  await using folder = await new TemporaryFiles().directory('query-groups-');
  const missing: readonly Bash[] = [
    {
      id: 'toolu-missing-search',
      command: 'agent-backlog items list -q "bridge"',
      output: '│  #1234  removed since',
    },
    {
      id: 'toolu-missing-pick',
      command: 'agent-backlog items inspect 1234',
      output: '◇  #1234 · bug · change · open',
    },
  ];

  const groups = await build(folder.path, {
    [FIRST]: [...lookups('alpha'), ...missing],
    [SECOND]: [...lookups('beta'), ...missing],
  });

  assert.deepEqual(groups, [
    { query_id: 'alpha', group_key: 'alpha' },
    { query_id: 'beta', group_key: 'beta' },
  ]);
});
