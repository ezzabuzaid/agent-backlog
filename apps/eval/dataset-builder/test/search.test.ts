import assert from 'node:assert/strict';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { HfDatasetLayout } from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';

import { BacklogRepository } from '@agent-backlog/backlog-store';

const START = Date.parse('2026-12-18T09:00:00.000Z');
const HOUR = 3_600_000;

type Call = {
  readonly command: string;
  readonly id: string;
  /** A hook refuses the call, or the session stops before its result. */
  readonly ends?: 'refused' | 'stopped';
};

type Session = {
  readonly id: string;
  readonly cwd: string;
  readonly start?: number;
  readonly entrypoint?: 'cli' | 'sdk-cli';
  readonly calls: readonly Call[];
};

const TWO_FLAGS =
  'agent-backlog items list -q "flaky push" && agent-backlog items list --similar "flaky push"';

// Each command line that a session runs, with the keyword searches and the
// --similar searches it publishes.
const lines: readonly (Omit<Call, 'id'> & {
  readonly search?: readonly string[];
  readonly similar?: readonly string[];
})[] = [
  {
    command: 'agent-backlog items list -q "Release Lock"',
    search: ['Release Lock'],
  },
  {
    command: 'agent-backlog items list --query "release lock"',
    search: ['release lock'],
  },
  { command: 'agent-backlog items list --query=mutex', search: ['mutex'] },
  {
    command: 'agent-backlog items list -q " release  lock "',
    search: [' release  lock '],
  },
  { command: 'agent-backlog items list -q " "' },
  { command: 'agent-backlog items list -q refused', ends: 'refused' },
  { command: 'agent-backlog items list -q stopped', ends: 'stopped' },
  {
    command: TWO_FLAGS,
    search: ['flaky push'],
    similar: ['flaky push'],
  },
  {
    command:
      'agent-backlog items list -q twice; agent-backlog items list -q twice',
    search: ['twice'],
  },
  {
    command:
      'agent-backlog --non-interactive items --no-color list -q mutex && agent-backlog --no-color items --json -q "release lock"',
    search: ['mutex', 'release lock'],
  },
  { command: 'agent-backlog --json list --search lock', search: ['lock'] },
  {
    command: 'agent-backlog items list -q version -q shown',
    search: ['shown'],
  },
  { command: 'agent-backlog -v items list -q lock' },
  { command: 'agent-backlog conditions list -q lock' },
  {
    command:
      'for q in mutex "release lock"; do echo "== $q"; agent-backlog items list -q "$q"; done',
    search: ['mutex', 'release lock'],
  },
  {
    command:
      'for q in mutex "release lock"; do echo "== $q"; agent-backlog list --similar "$q"; done',
    similar: ['mutex', 'release lock'],
  },
  { command: 'q=release; ls; agent-backlog list --search "$TOPIC"' },
  { command: 'q=release; ls; agent-backlog list --search "$HOME/notes"' },
  { command: 'q=release; ls; agent-backlog list --search "$q lock $TOPIC"' },
  { command: 'q=release; ls; agent-backlog list --search "$(cat query.txt)"' },
  {
    command:
      'find_items() { agent-backlog list --search ${=1}; }; find_items zsh',
    search: ['zsh'],
  },
  {
    command: 'agent-backlog items list -q lock; bash -c "if then"',
    search: ['lock'],
  },
  { command: 'agent-backlog list --search lock; if then' },
  { command: 'cd agent-backlog && bw list items --search lock' },
  { command: 'grep -rn "agent-backlog list --search lock" docs' },
];

const LINES = '7f1c2a90-0000-4000-8000-000000000001';
const EARLIER_COPY = '7f1c2a90-0000-4000-8000-000000000009';
const SMALLER_COPY = '7f1c2a90-0000-4000-8000-00000000000a';

// The side is the one that the hash of the session's id gives it.
const folders = [
  {
    id: '7f1c2a90-0000-4000-8000-000000000002',
    cwd: '/work/meddit/.claude/worktrees/fix-login',
    project: 'meddit',
    split: 'dev',
  },
  {
    id: '7f1c2a90-0000-4000-8000-000000000003',
    cwd: '/work/mutex',
    project: 'zukhruf',
    split: 'dev',
  },
  {
    id: '7f1c2a90-0000-4000-8000-000000000004',
    cwd: '/',
    project: undefined,
    split: 'test',
  },
  {
    id: '7f1c2a90-0000-4000-8000-000000000005',
    cwd: '/Users/someone',
    project: undefined,
    split: 'test',
  },
  {
    id: '7f1c2a90-0000-4000-8000-000000000006',
    cwd: '/home/someone',
    project: undefined,
    split: 'test',
  },
  {
    id: '7f1c2a90-0000-4000-8000-000000000007',
    cwd: '/work',
    entrypoint: 'sdk-cli',
    project: 'work',
    split: 'test',
  },
] as const;

const copied = {
  id: 'toolu-copied',
  command: 'agent-backlog items list -q copied',
};
const forked = {
  id: 'toolu-forked',
  command: 'agent-backlog items list -q forked',
};

const sessions: readonly Session[] = [
  {
    id: LINES,
    cwd: '/work/agent-backlog',
    calls: lines.map((line, at) => ({ ...line, id: `toolu-${at}` })),
  },
  ...folders.map((folder) => ({
    ...folder,
    calls: [{ id: `toolu-${folder.id}`, command: TWO_FLAGS }],
  })),
  {
    id: '7f1c2a90-0000-4000-8000-000000000008',
    cwd: '/work',
    start: START + HOUR,
    calls: [copied],
  },
  { id: EARLIER_COPY, cwd: '/work', calls: [copied] },
  { id: SMALLER_COPY, cwd: '/work', calls: [forked] },
  { id: '7f1c2a90-0000-4000-8000-00000000000b', cwd: '/work', calls: [forked] },
];

const stepAt = (start: number, call: number) =>
  new Date(start + (call + 1) * 1000).toISOString();

// refresh.test.ts, duplicate-judge.test.ts, duplicates.test.ts and
// coding-agent-sessions.test.ts hold copies; a fix goes to each. #9556 extracts
// them.
function transcript({
  id: session,
  cwd,
  start = START,
  entrypoint = 'cli',
  calls,
}: Session): string {
  const common = {
    isSidechain: false,
    userType: 'external',
    entrypoint,
    cwd,
    sessionId: session,
    version: '2.1.332',
  };
  const entries: Record<string, unknown>[] = [
    {
      ...common,
      timestamp: new Date(start).toISOString(),
      parentUuid: null,
      type: 'user',
      uuid: 'u-typed',
      message: { role: 'user', content: 'find the item' },
      origin: { kind: 'human' },
      promptSource: 'typed',
    },
  ];
  for (const [index, { id, command, ends }] of calls.entries()) {
    const timestamp = stepAt(start, index);
    entries.push({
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
    });
    if (ends === 'stopped') continue;
    const refused = ends === 'refused';
    const output = refused
      ? 'PreToolUse:Bash hook error: Use the nx target instead.'
      : '└  Done.';
    entries.push({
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
            is_error: refused,
          },
        ],
      },
      ...(refused
        ? {
            toolUseResult: `Error: ${output}`,
            toolDenialKind: 'permission-rule',
            permissionDecision: {
              decision: 'reject',
              source: 'hook',
              reasonType: 'hook',
              reasonCode: 'hook:PreToolUse',
            },
          }
        : { toolUseResult: { stdout: output } }),
    });
  }
  return entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
}

test('the published searches', async (t) => {
  await using home = await new TemporaryFiles().directory('searches-', {
    files: {
      'releases/agent-backlog-search/.gitkeep': '',
      'releases/agent-backlog-duplicates/.gitkeep': '',
      'releases/agent-backlog-duplicate-judge/.gitkeep': '',
      'src/gold/search/card.md': '# The searches\n',
      'src/gold/duplicates/card.md': '# The duplicates\n',
      'src/gold/duplicate-judge/card.md': '# The pairs\n',
    },
  });
  const transcripts = join(home.path, '.claude/projects/-work');
  await mkdir(transcripts, { recursive: true });
  const modified = new Date(Date.now() - 86_400_000);
  for (const session of sessions) {
    const file = join(transcripts, `${session.id}.jsonl`);
    await writeFile(file, transcript(session));
    await utimes(file, modified, modified);
  }
  const store = new BacklogRepository(join(home.path, '.agent-backlog'));
  try {
    for (const item of [
      { title: 'Lock the release', description: 'Closed: duplicate of #2' },
      { title: 'Freeze the release', description: 'by hand' },
    ])
      store.create(
        {
          name: 'agent-backlog',
          gitCommonDirectory: '/work/agent-backlog/.git',
        },
        { ...item, kind: 'feature', workType: 'change' },
      );
    // The draft refuses a dataset with no query, and this pair is one of each of
    // the other two.
    store.complete(2, { kind: 'duplicate', itemId: 1 });
  } finally {
    store.close();
  }

  const run = (script: string) =>
    new Command(
      process.execPath,
      [
        '--conditions=@agent-backlog/source',
        join(import.meta.dirname, '../src', script),
      ],
      { cwd: home.path, env: { HOME: home.path }, clock: globalThis },
    ).run();
  const refresh = await run('refresh.ts');
  assert.equal(refresh.exitCode, 0, refresh.output);
  const draft = await run('draft.ts');
  assert.equal(draft.exitCode, 0, draft.output);

  const folder = new DirFileSystem(
    join(home.path, 'output/agent-backlog-search'),
  );
  const topics = await Promise.all(
    ['search', 'similar'].flatMap((subset) =>
      ['dev', 'test'].map(async (split) => {
        const { corpus, queries } = await new HfDatasetLayout({
          subset,
          split,
          queries: {
            fields: [],
            parse: ({ text, at, group, project, automated }) => ({
              text: String(text),
              at,
              group,
              project,
              automated,
            }),
            stringify: (query) => query,
          },
        }).readTopics(folder);
        return {
          corpus,
          queries: [...queries].map(([id, query]) => ({
            id,
            subset,
            split,
            ...query,
          })),
        };
      }),
    ),
  );
  const queries = topics.flatMap((topic) => topic.queries);

  await t.test(
    'each command line gives the searches it ran, at the time of its step',
    () => {
      const ofLines = queries.filter(({ group }) => group === LINES);
      const textsAt = (at: string, of: string) =>
        ofLines
          .filter((query) => query.at === at && query.subset === of)
          .map(({ text }) => text)
          .sort();
      assert.deepEqual(
        lines.map(({ command }, index) => ({
          command,
          search: textsAt(stepAt(START, index), 'search'),
          similar: textsAt(stepAt(START, index), 'similar'),
        })),
        lines.map(({ command, search = [], similar = [] }) => ({
          command,
          search,
          similar,
        })),
      );
    },
  );

  await t.test('a search keeps its id from one release to the next', () => {
    assert.equal(
      queries.find(({ text }) => text === 'Release Lock')?.id,
      // From printf '["toolu-0","search","Release Lock"]' | sha256sum
      'search-e53f5b16d3811dfd',
    );
  });

  await t.test(
    'a search has the group and the side of its session, the project of its folder and whether it was automated',
    () => {
      assert.deepEqual(
        folders.flatMap(({ id }) =>
          queries
            .filter(({ group }) => group === id)
            .map(({ id: _id, at: _at, ...query }) => query),
        ),
        folders.flatMap(({ id, project, split, ...folder }) =>
          ['search', 'similar'].map((subset) => ({
            subset,
            split,
            text: 'flaky push',
            group: id,
            project,
            automated: 'entrypoint' in folder,
          })),
        ),
      );
    },
  );

  await t.test(
    'a tool call that two sessions hold is one search, of the session that started first, then of the smaller id',
    () => {
      assert.deepEqual(
        queries
          .filter(({ text }) => text === 'copied' || text === 'forked')
          .map(({ text, group }) => ({ text, group }))
          .sort((one, other) => (one.text < other.text ? -1 : 1)),
        [
          { text: 'copied', group: EARLIER_COPY },
          { text: 'forked', group: SMALLER_COPY },
        ],
      );
    },
  );

  await t.test('the corpus holds each item as filed', async () => {
    const [{ corpus } = { corpus: [] }] = topics;
    assert.deepEqual(await Array.fromAsync(corpus), [
      ['1', { title: 'Lock the release', text: 'Closed: duplicate of #2' }],
      ['2', { title: 'Freeze the release', text: 'by hand' }],
    ]);
  });
});
