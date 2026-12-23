import assert from 'node:assert/strict';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { runRefresh } from '../testing/run-refresh.ts';

const SESSION = '7f1c2a90-0000-4000-8000-0000000000b1';

type Bash = { readonly id: string; readonly command: string } & (
  | { readonly output: string }
  | { readonly refusal: string }
  | { readonly stopped: true }
);

// A Claude Code transcript in which the agent runs each command in its own step.
// A hook refuses a call with a refusal, and a stopped call has no result.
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
  for (const call of calls) {
    const { id, command } = call;
    entries.push({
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
    });
    if ('stopped' in call) continue;
    const refused = 'refusal' in call;
    entries.push({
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
            content: refused ? call.refusal : call.output,
            is_error: refused,
          },
        ],
      },
      ...(refused
        ? {
            toolUseResult: `Error: ${call.refusal}`,
            toolDenialKind: 'permission-rule',
            permissionDecision: {
              decision: 'reject',
              source: 'hook',
              reasonType: 'hook',
              reasonCode: 'hook:PreToolUse',
            },
          }
        : { toolUseResult: { stdout: call.output } }),
    });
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
        'SELECT tool_call, status FROM silver_backlog_searches ORDER BY tool_call',
      )
      .all()
      .map((row) => ({ ...row })),
    searches: database
      .prepare(
        'SELECT tool_call_id, seq, query, flag FROM silver_backlog_searches_parts ORDER BY step_id, seq',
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

test('a search whose call was refused, or has no result, gives no row', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { searches } = await build(folder.path, [
    {
      id: 'toolu-ran',
      command: 'agent-backlog items list -q ran',
      output: searchOutput,
    },
    {
      id: 'toolu-refused',
      command: 'agent-backlog items list -q refused',
      refusal: 'PreToolUse:Bash hook error: Use the nx target instead.',
    },
    {
      id: 'toolu-stopped',
      command: 'agent-backlog items list -q stopped',
      stopped: true,
    },
  ]);

  assert.deepEqual(
    searches.map(({ query }) => query),
    ['ran'],
  );
});

test('a search of another program in a line that names agent-backlog gives no row', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { searches } = await build(folder.path, [
    {
      id: 'toolu-bitwarden',
      command: 'cd agent-backlog && bw list items --search lock',
      output: '[]',
    },
  ]);

  assert.deepEqual(searches, []);
});

test('--query gives its search, with its text in the next word or after =', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { searches } = await build(folder.path, [
    {
      id: 'toolu-next',
      command: 'agent-backlog items list --query "release lock"',
      output: searchOutput,
    },
    {
      id: 'toolu-equals',
      command: 'agent-backlog items list --query=mutex',
      output: searchOutput,
    },
  ]);

  assert.deepEqual(
    searches.map(({ query, flag }) => ({ query, flag })),
    [
      { query: 'release lock', flag: 'search' },
      { query: 'mutex', flag: 'search' },
    ],
  );
});

test('a Bash call that runs no agent-backlog gives no row', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { lines, searches } = await build(folder.path, [
    { id: 'toolu-git', command: 'git status --short', output: '' },
    {
      id: 'toolu-grep',
      command: 'grep -rn "#9352" docs',
      output: 'docs/dataset-framework.md:187:#9352',
    },
  ]);

  assert.deepEqual(lines, []);
  assert.deepEqual(searches, []);
});

test('global options between the noun and the verb are skipped as the CLI skips them', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { searches } = await build(folder.path, [
    {
      id: 'toolu-between',
      command:
        'agent-backlog --non-interactive items --no-color list -q mutex && agent-backlog --no-color items --json -q "release lock"',
      output: searchOutput,
    },
  ]);

  assert.deepEqual(
    searches.map(({ query }) => query),
    ['mutex', 'release lock'],
  );
});

test('the verb form of the older CLI skips --json before its verb', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { searches } = await build(folder.path, [
    {
      id: 'toolu-old-json',
      command: 'agent-backlog --json list --search lock',
      output: '[{"id": 12}]',
    },
  ]);

  assert.deepEqual(
    searches.map(({ query }) => query),
    ['lock'],
  );
});

test('--version before the noun ends the run, so it gives no search', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { searches } = await build(folder.path, [
    {
      id: 'toolu-version',
      command: 'agent-backlog -v items list -q lock',
      output: '0.0.0',
    },
  ]);

  assert.deepEqual(searches, []);
});

test('a loop that prints a line before its search gives one search for each word, in both CLIs', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { searches } = await build(folder.path, [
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
    searches,
    [
      { id: 'toolu-loop', flag: 'search' },
      { id: 'toolu-old-loop', flag: 'similar' },
    ].flatMap(({ id, flag }) =>
      ['mutex', 'release lock'].map((query, seq) => ({
        tool_call_id: id,
        seq,
        query,
        flag,
      })),
    ),
  );
});

test('a query that holds a variable the line does not set, or a command, gives no search', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');
  const values = [
    '"$TOPIC"',
    '"$HOME/notes"',
    '"$q lock $TOPIC"',
    '"$(cat query.txt)"',
  ];

  const { searches } = await build(
    folder.path,
    values.map((value, at) => ({
      id: `toolu-${at}`,
      command: `q=release; ls; agent-backlog list --search ${value}`,
      output: searchOutput,
    })),
  );

  assert.deepEqual(searches, []);
});

test('a query keeps its spaces as the agent wrote them, and a blank query gives no search', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { searches } = await build(folder.path, [
    {
      id: 'toolu-spaces',
      command: 'agent-backlog items list -q " release  lock "',
      output: searchOutput,
    },
    {
      id: 'toolu-blank',
      command: 'agent-backlog items list -q " "',
      output: searchOutput,
    },
  ]);

  assert.deepEqual(
    searches.map(({ query }) => query),
    [' release  lock '],
  );
});

test('a line that only zsh can parse gives its search', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { searches } = await build(folder.path, [
    {
      id: 'toolu-zsh',
      command:
        'find_items() { agent-backlog list --search ${=1}; }; find_items lock',
      output: searchOutput,
    },
  ]);

  assert.deepEqual(
    searches.map(({ query }) => query),
    ['lock'],
  );
});

test('a script inside the line that no shell can parse leaves the search before it', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { searches } = await build(folder.path, [
    {
      id: 'toolu-inner',
      command: 'agent-backlog items list -q lock; bash -c "if then"',
      output: searchOutput,
    },
  ]);

  assert.deepEqual(
    searches.map(({ query }) => query),
    ['lock'],
  );
});

test('a line that no shell can parse gives no search', async () => {
  await using folder = await new TemporaryFiles().directory('silver-');

  const { searches } = await build(folder.path, [
    {
      id: 'toolu-broken',
      command: 'agent-backlog list --search lock; if then',
      output: "syntax error near unexpected token `then'",
    },
  ]);

  assert.deepEqual(searches, []);
});
