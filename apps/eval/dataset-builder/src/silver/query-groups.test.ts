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

// Copied from build() of searches.test.ts; this copy reads the groups.
// Writes each session's transcript into bronze and refreshes every silver
// dataset from it, in one file, as one elt run.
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
  backlog.close();
  const warehousePath = join(folder, 'warehouse.sqlite');
  await refreshSilver({ root, backlogPath, path: warehousePath });

  using database = open(warehousePath, { readOnly: true });
  return database
    .prepare(
      `SELECT search.tool_call_id, query.group_key
      FROM silver_query_groups AS query
      LEFT JOIN silver_searches AS search ON search.search_id = query.query_id
      ORDER BY search.tool_call_id`,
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

test('the group of each search is its session, also when two sessions search one text', async () => {
  await using folder = await new TemporaryFiles().directory('query-groups-');

  const groups = await build(folder.path, {
    [FIRST]: [
      search('toolu-a', 'release lock'),
      search('toolu-b', 'flaky push'),
    ],
    [SECOND]: [search('toolu-c', 'flaky push')],
  });

  assert.deepEqual(groups, [
    { tool_call_id: 'toolu-a', group_key: FIRST },
    { tool_call_id: 'toolu-b', group_key: FIRST },
    { tool_call_id: 'toolu-c', group_key: SECOND },
  ]);
});
