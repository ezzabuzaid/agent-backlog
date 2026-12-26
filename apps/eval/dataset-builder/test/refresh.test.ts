import assert from 'node:assert/strict';
import {
  chmod,
  mkdir,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';

import { BacklogRepository } from '@agent-backlog/backlog-store';

const SESSION = '7f1c2a90-0000-4000-8000-0000000000d4';

type Bash = { readonly id: string; readonly command: string };

// Copied from transcript() of search.test.ts; this copy writes one
// session, whose calls all return, at one time. #9556 extracts every copy.
function transcript(timestamp: string, calls: readonly Bash[]): string {
  const common = {
    isSidechain: false,
    userType: 'external',
    entrypoint: 'cli',
    cwd: '/work',
    sessionId: SESSION,
    version: '2.1.332',
    timestamp,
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
  for (const { id, command } of calls)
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
              content: '└  Done.',
              is_error: false,
            },
          ],
        },
        toolUseResult: { stdout: '└  Done.' },
      },
    );
  return entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
}

// The lines of the refresh, between the count of the declarations and that of
// the datasets. No home here has a releases folder, so each dataset is refused
// after the refresh.
async function runRefresh(home: string): Promise<string[]> {
  const { stdout, output } = await new Command(
    'capricious-datasets',
    ['build'],
    {
      cwd: home,
      env: {
        HOME: home,
        PATH: process.env.PATH,
        NODE_OPTIONS: '--conditions=@agent-backlog/source',
      },
      clock: globalThis,
    },
  ).run();
  const lines = stdout.trimEnd().split('\n');
  assert.equal(lines.at(-1), '0 built, 3 failed', output);
  return lines.slice(1, -1);
}

// The store dates each write by the clock of SQLite, which a test cannot set, and
// an item changed in the millisecond of its creation reads as never changed. So
// the change is written again until the store gives it a later date.
async function changeLater(
  store: BacklogRepository,
  { id, createdAtMs }: ReturnType<BacklogRepository['create']>,
  change: Parameters<BacklogRepository['update']>[1],
  signal: AbortSignal,
): Promise<void> {
  while (store.update(id, change).updatedAtMs <= createdAtMs)
    await setImmediate(undefined, { signal });
}

test('a run prints what each copy wrote and what each rule made, and a second run with nothing new writes only the events, which it copies in full', async () => {
  await using home = await new TemporaryFiles().directory('refresh-');
  await symlink(join(import.meta.dirname, '../src'), join(home.path, 'src'));
  const transcripts = join(home.path, '.claude/projects/-work');
  await mkdir(transcripts, { recursive: true });
  const file = join(transcripts, `${SESSION}.jsonl`);
  await writeFile(
    file,
    transcript('2026-12-19T09:00:00.000Z', [
      { id: 'toolu-other', command: 'git status --short' },
      { id: 'toolu-read', command: 'cat agent-backlog/README.md' },
      {
        id: 'toolu-search',
        command: 'agent-backlog items list -q "release lock"',
      },
      { id: 'toolu-pick', command: 'agent-backlog items inspect 1' },
    ]),
  );
  const modified = new Date(Date.now() - 86_400_000);
  await utimes(file, modified, modified);
  const repository = {
    name: 'agent-backlog',
    gitCommonDirectory: '/work/agent-backlog/.git',
  };
  const store = new BacklogRepository(join(home.path, '.agent-backlog'));
  try {
    store.create(
      repository,
      { title: 'Search the backlog', kind: 'feature', workType: 'change' },
      [],
      { session: SESSION, action: 'add' },
    );
    const removed = store.create(repository, {
      title: 'Drop the old index',
      kind: 'debt',
      workType: 'internal',
    });
    store.remove(removed.id);
  } finally {
    store.close();
  }

  const first = await runRefresh(home.path);
  const second = await runRefresh(home.path);

  const rules = [
    'silver_backlog_searches: 1 computed, 2 empty, 0 failed',
    'gold_duplicate_judge_tickets: 1 computed, 0 empty, 0 failed',
  ];
  assert.deepEqual(first, [
    'backlog_items: 1 written, 0 deleted',
    'completed_into: 0 written, 0 deleted',
    'filed_items: 1 written, 0 deleted',
    'item_events: 1 written, 0 deleted',
    'backlog_item_tombstones: 1 written, 0 deleted',
    'repositories: 1 written, 0 deleted',
    'sessions: 1 written, 0 deleted',
    'steps: 5 written, 0 deleted',
    'tool_calls: 4 written, 0 deleted',
    ...rules,
  ]);
  assert.deepEqual(second, [
    'backlog_items: 0 written, 0 deleted',
    'completed_into: 0 written, 0 deleted',
    'filed_items: 0 written, 0 deleted',
    'item_events: 1 written, 0 deleted',
    'backlog_item_tombstones: 0 written, 0 deleted',
    'repositories: 0 written, 0 deleted',
    'sessions: 0 written, 0 deleted',
    'steps: 0 written, 0 deleted',
    'tool_calls: 0 written, 0 deleted',
    ...rules,
  ]);
});

test('a run after an item was removed deletes its filed text and its link from their copies', async () => {
  await using home = await new TemporaryFiles().directory('refresh-');
  await symlink(join(import.meta.dirname, '../src'), join(home.path, 'src'));
  await mkdir(join(home.path, '.claude/projects'), { recursive: true });
  const store = new BacklogRepository(join(home.path, '.agent-backlog'));
  const copies = async () =>
    (await runRefresh(home.path)).filter((line) =>
      /^(?:backlog_items|completed_into|filed_items):/.test(line),
    );
  try {
    for (const title of ['Search the backlog', 'Find an item'])
      store.create(
        {
          name: 'agent-backlog',
          gitCommonDirectory: '/work/agent-backlog/.git',
        },
        { title, kind: 'feature', workType: 'change' },
      );
    store.complete(2, { kind: 'duplicate', itemId: 1 });

    const first = await copies();
    store.remove(2);
    const second = await copies();

    assert.deepEqual(first, [
      'backlog_items: 2 written, 0 deleted',
      'completed_into: 1 written, 0 deleted',
      'filed_items: 2 written, 0 deleted',
    ]);
    assert.deepEqual(second, [
      'backlog_items: 0 written, 1 deleted',
      'completed_into: 0 written, 1 deleted',
      'filed_items: 0 written, 1 deleted',
    ]);
  } finally {
    store.close();
  }
});

test('a ticket is one row of the filed tickets however it was changed since', async (t) => {
  await using home = await new TemporaryFiles().directory('refresh-');
  await symlink(join(import.meta.dirname, '../src'), join(home.path, 'src'));
  const transcripts = join(home.path, '.claude/projects/-work');
  await mkdir(transcripts, { recursive: true });
  const file = join(transcripts, `${SESSION}.jsonl`);
  const filing =
    'agent-backlog items create --title "Trim the output" --description "One line an item."';
  await writeFile(
    file,
    transcript(new Date().toISOString(), [
      { id: 'toolu-first-try', command: filing },
      { id: 'toolu-filed', command: filing },
    ]),
  );
  const modified = new Date(Date.now() - 86_400_000);
  await utimes(file, modified, modified);
  const repository = {
    name: 'agent-backlog',
    gitCommonDirectory: '/work/agent-backlog/.git',
  };
  const store = new BacklogRepository(join(home.path, '.agent-backlog'));
  try {
    const neverChanged = {
      title: 'Rank the results',
      description: 'By score.',
      kind: 'feature',
      workType: 'change',
    } as const;
    store.create(repository, neverChanged);
    const filedByCommand = store.create(repository, {
      ...neverChanged,
      title: 'Trim the output',
      description: 'One line an item.',
    });
    await changeLater(
      store,
      filedByCommand,
      { description: 'One line an item.\n\nDone: the ids stay.' },
      t.signal,
    );
    const noCommand = store.create(repository, {
      ...neverChanged,
      title: 'Lock the release',
    });
    await changeLater(store, noCommand, { description: 'By hand.' }, t.signal);
    const other = store.create(
      { name: 'zukhruf', gitCommonDirectory: '/work/zukhruf/.git' },
      { ...neverChanged, title: 'Copy the lock' },
    );
    const moved = store.create(repository, {
      ...neverChanged,
      title: 'Open the lock',
    });
    await changeLater(
      store,
      moved,
      { repositoryId: other.repositoryId },
      t.signal,
    );
  } finally {
    store.close();
  }

  const lines = await runRefresh(home.path);

  assert.deepEqual(
    lines.filter((line) =>
      /^(?:repositories|gold_duplicate_judge_tickets):/.test(line),
    ),
    [
      'repositories: 2 written, 0 deleted',
      'gold_duplicate_judge_tickets: 5 computed, 0 empty, 0 failed',
    ],
  );
});

test('an output folder that others can open is closed before any copy, so a refresh that fails leaves it closed', async () => {
  await using home = await new TemporaryFiles().directory('refresh-');
  await symlink(join(import.meta.dirname, '../src'), join(home.path, 'src'));
  const output = join(home.path, 'output');
  await mkdir(join(home.path, '.claude', 'projects'), { recursive: true });
  await mkdir(output);
  await chmod(output, 0o755);

  await assert.rejects(runRefresh(home.path), /the refresh failed/);

  assert.equal((await stat(output)).mode & 0o777, 0o700);
});
