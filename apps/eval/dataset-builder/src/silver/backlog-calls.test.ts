import assert from 'node:assert/strict';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { runRefresh } from '../testing/run-refresh.ts';

const SESSION = '7f1c2a90-0000-4000-8000-0000000000b1';

type Bash = {
  readonly id: string;
  readonly command: string;
  readonly output: string;
};

// A Claude Code transcript in which the agent runs each command in its own step.
function transcript(at: Date, calls: readonly Bash[]): string {
  const common = {
    isSidechain: false,
    timestamp: at.toISOString(),
    userType: 'external',
    entrypoint: 'cli',
    cwd: '/work',
    sessionId: SESSION,
    version: '2.1.332',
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
  for (const { id, command, output } of calls) {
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
  }
  return entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
}

// Runs the refresh script on the transcript and an empty backlog.
async function build(folder: string, calls: readonly Bash[]) {
  const at = new Date(Date.now() - 86_400_000);
  const file = join(folder, '.claude', 'projects', '-work', `${SESSION}.jsonl`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, transcript(at, calls));
  await utimes(file, at, at);

  new BacklogRepository(join(folder, '.agent-backlog')).close();
  await runRefresh(folder);

  using database = open(join(folder, 'output/warehouse.sqlite'), {
    readOnly: true,
  });
  return {
    lines: database
      .prepare(
        'SELECT tool_call, status FROM silver_backlog_calls ORDER BY tool_call',
      )
      .all()
      .map((row) => ({ ...row })),
    calls: database
      .prepare(
        'SELECT tool_call_id, seq, kind, query, flag, item_id, shown_ids FROM silver_backlog_calls_parts ORDER BY step_id, seq',
      )
      .all()
      .map((row) => ({ ...row })),
  };
}

const searchOutput = [
  '┌  agent-backlog',
  '│',
  '│  #9393  datasets: DatasetBuilder waits on #8990',
  '│      agent-backlog · feature · change · open · 2 hours ago',
  '│  #8990  eval-dataset: rebuild the data sourcing as a medallion pipeline',
  '│      agent-backlog · debt · change · ready · 1 day ago',
  '└  Done.',
].join('\n');

test('a search, a list and a pick of the current CLI each become one row', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { calls } = await build(folder.path, [
    {
      id: 'toolu-search',
      command: 'agent-backlog items list -q "release lock"',
      output: searchOutput,
    },
    {
      id: 'toolu-list',
      command: 'agent-backlog items list --status open -n 5',
      output: searchOutput,
    },
    {
      id: 'toolu-pick',
      command: 'agent-backlog items inspect 9393',
      output: '◇  #9393 · feature · change · open',
    },
  ]);

  assert.deepEqual(calls, [
    {
      tool_call_id: 'toolu-search',
      seq: 0,
      kind: 'search',
      query: 'release lock',
      flag: 'search',
      item_id: null,
      shown_ids: '[9393,8990]',
    },
    {
      tool_call_id: 'toolu-list',
      seq: 0,
      kind: 'list',
      query: null,
      flag: null,
      item_id: null,
      shown_ids: null,
    },
    {
      tool_call_id: 'toolu-pick',
      seq: 0,
      kind: 'pick',
      query: null,
      flag: null,
      item_id: 9393,
      shown_ids: null,
    },
  ]);
});

test('the verb form of the older CLI gives its searches, flags and picks', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { calls } = await build(folder.path, [
    {
      id: 'toolu-old-search',
      command: "agent-backlog list --search 'bronze copy'",
      output: '│  #12  copy the sessions into bronze',
    },
    {
      id: 'toolu-old-similar',
      command: 'agent-backlog list --similar "sessions are lost"',
      output: '[{"id": 12, "title": "copy the sessions into bronze"}]',
    },
    {
      id: 'toolu-old-pick',
      command: 'agent-backlog show 12',
      output: '#12 copy the sessions into bronze',
    },
  ]);

  assert.deepEqual(calls, [
    {
      tool_call_id: 'toolu-old-search',
      seq: 0,
      kind: 'search',
      query: 'bronze copy',
      flag: 'search',
      item_id: null,
      shown_ids: '[12]',
    },
    {
      tool_call_id: 'toolu-old-similar',
      seq: 0,
      kind: 'search',
      query: 'sessions are lost',
      flag: 'similar',
      item_id: null,
      shown_ids: '[12]',
    },
    {
      tool_call_id: 'toolu-old-pick',
      seq: 0,
      kind: 'pick',
      query: null,
      flag: null,
      item_id: 12,
      shown_ids: null,
    },
  ]);
});

test('the calls of one command line share its tool call and keep their order in it', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { lines, calls } = await build(folder.path, [
    {
      id: 'toolu-line',
      command:
        'agent-backlog items list -q "warehouse" && agent-backlog items inspect 8990',
      output: searchOutput,
    },
  ]);

  assert.deepEqual(lines, [
    {
      tool_call: JSON.stringify([SESSION, SESSION, 'toolu-line']),
      status: 'computed',
    },
  ]);
  assert.deepEqual(
    calls.map(({ tool_call_id, seq, kind, item_id }) => ({
      tool_call_id,
      seq,
      kind,
      item_id,
    })),
    [
      { tool_call_id: 'toolu-line', seq: 0, kind: 'search', item_id: null },
      { tool_call_id: 'toolu-line', seq: 1, kind: 'pick', item_id: 8990 },
    ],
  );
});

test('shown_ids holds the results the output printed, not an id a title names', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { calls } = await build(folder.path, [
    {
      id: 'toolu-json',
      command: 'agent-backlog items list --query bronze --json | jq -c .items',
      output:
        '[{"id":9352,"title":"split bronze from #8990 and 2026-12-18","repositoryId":52},{"id":83,"title":"bronze"}]',
    },
  ]);

  assert.deepEqual(
    calls.map(({ shown_ids }) => shown_ids),
    ['[9352,83]'],
  );
});

test('a Bash call that runs no agent-backlog gives no row', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { lines, calls } = await build(folder.path, [
    { id: 'toolu-git', command: 'git status --short', output: '' },
    {
      id: 'toolu-grep',
      command: 'grep -rn "#9352" docs',
      output: 'docs/dataset-framework.md:187:#9352',
    },
  ]);

  assert.deepEqual(lines, []);
  assert.deepEqual(calls, []);
});

test('a search and a pick with a global option before the noun give the rows they give without it', async () => {
  await using plain = await new TemporaryFiles().directory('silver-');
  await using global = await new TemporaryFiles().directory('silver-');

  const without = await build(plain.path, [
    {
      id: 'toolu-search',
      command: 'agent-backlog items list -q "release lock"',
      output: searchOutput,
    },
    {
      id: 'toolu-pick',
      command: 'agent-backlog items inspect 9393',
      output: '◇  #9393 · feature · change · open',
    },
  ]);
  const withGlobal = await build(global.path, [
    {
      id: 'toolu-search',
      command: 'agent-backlog --json items list -q "release lock"',
      output: searchOutput,
    },
    {
      id: 'toolu-pick',
      command: 'agent-backlog --json items inspect 9393',
      output: '◇  #9393 · feature · change · open',
    },
  ]);

  assert.equal(without.calls.length, 2);
  assert.deepEqual(withGlobal.calls, without.calls);
});

test('global options between the noun and the verb are skipped as the CLI skips them', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { calls } = await build(folder.path, [
    {
      id: 'toolu-between',
      command:
        'agent-backlog --non-interactive items --no-color inspect 9393 && agent-backlog --no-color items --json -q "release lock"',
      output: searchOutput,
    },
  ]);

  assert.deepEqual(
    calls.map(({ kind, item_id, query }) => ({ kind, item_id, query })),
    [
      { kind: 'pick', item_id: 9393, query: null },
      { kind: 'search', item_id: null, query: 'release lock' },
    ],
  );
});

test('the verb form of the older CLI skips --json before its verb', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { calls } = await build(folder.path, [
    {
      id: 'toolu-old-json',
      command: 'agent-backlog --json show 12',
      output: '{"id": 12}',
    },
  ]);

  assert.deepEqual(
    calls.map(({ kind, item_id }) => ({ kind, item_id })),
    [{ kind: 'pick', item_id: 12 }],
  );
});

test('--version before the noun ends the run, so it gives no call', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { calls } = await build(folder.path, [
    {
      id: 'toolu-version',
      command: 'agent-backlog -v items inspect 9393',
      output: '0.0.0',
    },
  ]);

  assert.deepEqual(calls, []);
});

test('a create of each CLI becomes a row with the ids its output printed', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { calls } = await build(folder.path, [
    {
      id: 'toolu-create',
      command: 'agent-backlog items create --title "release lock"',
      output: '#9571',
    },
    {
      id: 'toolu-old-create',
      command: 'agent-backlog add "bronze copy" --kind feature --json',
      output: '{"id": 12}',
    },
  ]);

  assert.deepEqual(calls, [
    {
      tool_call_id: 'toolu-create',
      seq: 0,
      kind: 'create',
      query: null,
      flag: null,
      item_id: null,
      shown_ids: '[9571]',
    },
    {
      tool_call_id: 'toolu-old-create',
      seq: 0,
      kind: 'create',
      query: null,
      flag: null,
      item_id: null,
      shown_ids: '[12]',
    },
  ]);
});

test('a loop that prints a line before its search gives one search for each word, in both CLIs', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { calls } = await build(folder.path, [
    {
      id: 'toolu-loop',
      command:
        'for q in mutex "release lock"; do echo "== $q"; agent-backlog items list -q "$q"; done',
      output: searchOutput,
    },
    {
      id: 'toolu-old-loop',
      command:
        'for q in mutex "release lock"; do echo "== $q"; agent-backlog list --similar "$q"; done',
      output: searchOutput,
    },
  ]);

  assert.deepEqual(
    calls.map(({ tool_call_id, seq, kind, query, flag }) => ({
      tool_call_id,
      seq,
      kind,
      query,
      flag,
    })),
    [
      { id: 'toolu-loop', flag: 'search' },
      { id: 'toolu-old-loop', flag: 'similar' },
    ].flatMap(({ id, flag }) =>
      ['mutex', 'release lock'].map((query, seq) => ({
        tool_call_id: id,
        seq,
        kind: 'search',
        query,
        flag,
      })),
    ),
  );
});

test('a variable that the line sets is known after another command of the line', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { calls } = await build(folder.path, [
    {
      id: 'toolu-set',
      command: 'q=lock; ls; agent-backlog list --search "$q"',
      output: searchOutput,
    },
  ]);

  assert.deepEqual(
    calls.map(({ kind, query }) => ({ kind, query })),
    [{ kind: 'search', query: 'lock' }],
  );
});

test('a query that holds a variable the line does not set, or a command, is a list with no query', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');
  const values = [
    '"$TOPIC"',
    '"$HOME/notes"',
    '"$q lock $TOPIC"',
    '"$(cat query.txt)"',
  ];

  const { calls } = await build(
    folder.path,
    values.map((value, at) => ({
      id: `toolu-${at}`,
      command: `q=release; ls; agent-backlog list --search ${value}`,
      output: searchOutput,
    })),
  );

  assert.deepEqual(
    calls.map(({ tool_call_id, kind, query }) => ({
      tool_call_id,
      kind,
      query,
    })),
    values.map((_, at) => ({
      tool_call_id: `toolu-${at}`,
      kind: 'list',
      query: null,
    })),
  );
});

test('a line that only zsh can parse gives its search', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { calls } = await build(folder.path, [
    {
      id: 'toolu-zsh',
      command:
        'find_items() { agent-backlog list --search ${=1}; }; find_items lock',
      output: searchOutput,
    },
  ]);

  assert.deepEqual(
    calls.map(({ kind, query }) => ({ kind, query })),
    [{ kind: 'search', query: 'lock' }],
  );
});

test('a line that no shell can parse gives no call', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { calls } = await build(folder.path, [
    {
      id: 'toolu-broken',
      command: 'agent-backlog list --search lock; if then',
      output: "syntax error near unexpected token `then'",
    },
  ]);

  assert.deepEqual(calls, []);
});
