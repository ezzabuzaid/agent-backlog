import assert from 'node:assert/strict';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { refreshSilver } from './refresh.ts';

const FIRST = '7f1c2a90-0000-4000-8000-0000000000f1';
const SECOND = '7f1c2a90-0000-4000-8000-0000000000f2';
const START = Date.parse('2026-12-18T09:00:00.000Z');

type Bash = {
  readonly id: string;
  readonly command: string;
  readonly output: string;
};

// Copied from transcript() of query-groups.test.ts, unchanged.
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

// Files one backlog item for each creation time, ids from 1 in order, writes
// each session's transcript and the transcript of one subagent of each session
// in `subagents`, and refreshes silver from both as one elt run.
async function build(
  folder: string,
  {
    sessions,
    subagents = {},
    createdAtMs = [],
  }: {
    sessions: Readonly<Record<string, readonly Bash[]>>;
    subagents?: Readonly<Record<string, readonly Bash[]>>;
    createdAtMs?: readonly number[];
  },
) {
  const root = join(folder, 'claude');
  const modified = new Date(Date.now() - 86_400_000);
  for (const [session, calls] of Object.entries(sessions)) {
    const file = join(root, 'projects', '-work', `${session}.jsonl`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, transcript(session, calls));
    await utimes(file, modified, modified);
  }
  for (const [session, calls] of Object.entries(subagents)) {
    const file = join(
      root,
      'projects',
      '-work',
      session,
      'subagents',
      'agent-a1b2c3.jsonl',
    );
    await mkdir(dirname(file), { recursive: true });
    const sidechain = transcript(session, calls)
      .trimEnd()
      .split('\n')
      .map((line) =>
        JSON.stringify({
          ...JSON.parse(line),
          isSidechain: true,
          agentId: 'a1b2c3',
        }),
      );
    await writeFile(file, sidechain.join('\n') + '\n');
    await utimes(file, modified, modified);
  }

  const store = new BacklogRepository(folder);
  try {
    for (const [index] of createdAtMs.entries())
      store.create(
        {
          name: 'agent-backlog',
          gitCommonDirectory: '/work/agent-backlog/.git',
        },
        { title: `item ${index + 1}`, kind: 'feature', workType: 'change' },
      );
  } finally {
    store.close();
  }
  {
    using backlog = open(store.databasePath);
    for (const [index, at] of createdAtMs.entries())
      backlog
        .prepare('UPDATE backlog_items SET created_at_ms = ? WHERE id = ?')
        .run(at, index + 1);
  }

  const warehousePath = join(folder, 'warehouse.sqlite');
  await refreshSilver({
    root,
    backlogPath: store.databasePath,
    bronzePath: join(folder, 'raw', 'bronze.sqlite'),
    warehousePath,
  });

  using database = open(warehousePath, { readOnly: true });
  return database
    .prepare(
      'SELECT session_id, pick_tool_call_id, session_touched_answer_before, answer_age_ms FROM silver_lookup_facts ORDER BY session_id, pick_tool_call_id',
    )
    .all()
    .map((row) => ({ ...row }));
}

const searchOutput = [
  '┌  agent-backlog',
  '│',
  '│  #1  item 1',
  '│      agent-backlog · feature · change · open · 2 hours ago',
  '└  Done.',
].join('\n');

const search: Bash = {
  id: 'toolu-search',
  command: 'agent-backlog items list -q "item"',
  output: searchOutput,
};

function pick(id: string, item: number): Bash {
  return {
    id,
    command: `agent-backlog items inspect ${item}`,
    output: `◇  #${item} · feature · change · open`,
  };
}

test('a pick of the answer earlier in the session marks the lookup as touched before', async () => {
  await using folder = await new TemporaryFiles().directory('lookup-facts-');

  const facts = await build(folder.path, {
    sessions: {
      [FIRST]: [pick('toolu-earlier', 1), search, pick('toolu-pick', 1)],
    },
  });

  assert.deepEqual(
    facts.map(({ pick_tool_call_id, session_touched_answer_before }) => ({
      pick_tool_call_id,
      session_touched_answer_before,
    })),
    [{ pick_tool_call_id: 'toolu-pick', session_touched_answer_before: 1 }],
  );
});

test('a pick of the answer in a subagent of the session before the search marks the lookup as touched before', async () => {
  await using folder = await new TemporaryFiles().directory('lookup-facts-');

  const facts = await build(folder.path, {
    sessions: {
      [FIRST]: [pick('toolu-other-item', 2), search, pick('toolu-pick', 1)],
    },
    subagents: { [FIRST]: [pick('toolu-subagent', 1)] },
  });

  assert.deepEqual(
    facts.map(({ pick_tool_call_id, session_touched_answer_before }) => ({
      pick_tool_call_id,
      session_touched_answer_before,
    })),
    [{ pick_tool_call_id: 'toolu-pick', session_touched_answer_before: 1 }],
  );
});

test('a call earlier in the command line of the search counts as before it', async () => {
  await using folder = await new TemporaryFiles().directory('lookup-facts-');

  const facts = await build(folder.path, {
    sessions: {
      [FIRST]: [
        {
          id: 'toolu-line',
          command:
            'agent-backlog items update 1 --status done && agent-backlog items list -q "item" && agent-backlog items inspect 1',
          output: searchOutput,
        },
      ],
    },
  });

  assert.deepEqual(
    facts.map(({ pick_tool_call_id, session_touched_answer_before }) => ({
      pick_tool_call_id,
      session_touched_answer_before,
    })),
    [{ pick_tool_call_id: 'toolu-line', session_touched_answer_before: 1 }],
  );
});

test('a pick of the answer only in another session, or only after the search, does not mark it', async () => {
  await using folder = await new TemporaryFiles().directory('lookup-facts-');

  const facts = await build(folder.path, {
    sessions: {
      [FIRST]: [
        pick('toolu-other-item', 2),
        search,
        pick('toolu-pick', 1),
        pick('toolu-later', 1),
      ],
      [SECOND]: [pick('toolu-other-session', 1)],
    },
  });

  assert.deepEqual(
    facts.map(
      ({ session_id, pick_tool_call_id, session_touched_answer_before }) => ({
        session_id,
        pick_tool_call_id,
        session_touched_answer_before,
      }),
    ),
    [
      {
        session_id: FIRST,
        pick_tool_call_id: 'toolu-pick',
        session_touched_answer_before: 0,
      },
    ],
  );
});

test('the answer age is the time of the search minus the time the answer was filed', async () => {
  await using folder = await new TemporaryFiles().directory('lookup-facts-');

  const facts = await build(folder.path, {
    sessions: { [FIRST]: [search, pick('toolu-pick', 1)] },
    createdAtMs: [START - 3_600_000],
  });

  assert.deepEqual(
    facts.map(({ answer_age_ms }) => answer_age_ms),
    [3_600_000 + 1000],
  );
});

test('a lookup whose answer is not in bronze has no answer age', async () => {
  await using folder = await new TemporaryFiles().directory('lookup-facts-');

  const facts = await build(folder.path, {
    sessions: { [FIRST]: [search, pick('toolu-pick', 99)] },
    createdAtMs: [START - 3_600_000],
  });

  assert.deepEqual(
    facts.map(({ answer_age_ms }) => answer_age_ms),
    [null],
  );
});
