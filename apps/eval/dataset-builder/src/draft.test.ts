import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { hash } from 'node:crypto';
import {
  access,
  mkdir,
  readFile,
  readdir,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { HfDatasetLayout, type QueryFormat } from '@zukhruf/evals/ranking';
import { DirFileSystem, TemporaryFiles } from '@zukhruf/fs';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { runRefresh } from './testing/run-refresh.ts';

const START = Date.parse('2026-12-18T09:00:00.000Z');

// The first byte of sha256('agent-backlog-search:<session>') is below 128 for
// the dev sessions and not for the test sessions.
const DEV_SESSION = '7f1c2a90-0000-4000-8000-000000000002';
const OTHER_DEV_SESSION = '7f1c2a90-0000-4000-8000-000000000003';
const TEST_SESSION = '7f1c2a90-0000-4000-8000-000000000001';
const OTHER_TEST_SESSION = '7f1c2a90-0000-4000-8000-000000000004';

type Search = { readonly flag: '-q' | '--similar'; readonly text: string };

const sessions: Readonly<Record<string, readonly Search[]>> = {
  [DEV_SESSION]: [
    { flag: '-q', text: 'release lock' },
    { flag: '--similar', text: 'sessions are lost after a restart' },
    { flag: '-q', text: 'reaper' },
  ],
  [OTHER_DEV_SESSION]: [{ flag: '-q', text: 'parquet' }],
  [TEST_SESSION]: [
    { flag: '-q', text: 'warm start' },
    { flag: '--similar', text: 'the index is built twice' },
  ],
  [OTHER_TEST_SESSION]: [{ flag: '-q', text: 'devbox timer' }],
};

// Ids from 1, in order. #3 asks for #1, whose group is on the test side, and #4
// asks for #2, whose group is on the dev side.
const items = [
  {
    title: 'Rank the backlog',
    description:
      'Rank by score.\nClosed: duplicate of #3 (Order the results).\nMeasured on dev.',
  },
  { title: 'Look up an item', description: 'by title' },
  { title: 'Order the results', description: 'best first' },
  { title: 'Find an item', description: 'duplicate of #2' },
  { title: 'Trim the output', description: 'folded into #6' },
  { title: 'Shorten the output', description: 'one line for each item' },
];

// Copied from transcript() of query-groups.test.ts; this copy takes searches
// and writes their calls. #9556 extracts every copy.
function transcript(session: string, searches: readonly Search[]): string {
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
  for (const [index, { flag, text }] of searches.entries()) {
    const id = `toolu-${session}-${index}`;
    const timestamp = new Date(START + (index + 1) * 1000).toISOString();
    const command = `agent-backlog items list ${flag} "${text}"`;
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
              content: '└  Done.',
              is_error: false,
            },
          ],
        },
        toolUseResult: { stdout: '└  Done.' },
      },
    );
  }
  return entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
}

// A home folder that is also the project folder of a run: the sessions, the
// backlog, and the releases folder and the card of each dataset.
async function draftHome() {
  const home = await new TemporaryFiles().directory('draft-', {
    files: {
      'releases/agent-backlog-search/.gitkeep': '',
      'releases/agent-backlog-duplicates/.gitkeep': '',
      'src/gold/search/card.md': '# The searches\n',
      'src/gold/duplicates/card.md': '# The duplicates\n',
    },
  });
  const modified = new Date(Date.now() - 86_400_000);
  for (const [session, searches] of Object.entries(sessions)) {
    const file = join(home.path, '.claude/projects/-work', `${session}.jsonl`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, transcript(session, searches));
    await utimes(file, modified, modified);
  }
  const store = new BacklogRepository(join(home.path, '.agent-backlog'));
  try {
    for (const item of items)
      store.create(
        {
          name: 'agent-backlog',
          gitCommonDirectory: '/work/agent-backlog/.git',
        },
        { ...item, kind: 'feature', workType: 'change' },
      );
  } finally {
    store.close();
  }
  return home;
}

async function runDraft(home: string) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      '--conditions=@agent-backlog/source',
      join(import.meta.dirname, 'draft.ts'),
    ],
    { cwd: home, env: { HOME: home } },
  );
  return stdout.trimEnd().split('\n');
}

const everyField: QueryFormat<Readonly<Record<string, unknown>>> = {
  fields: [],
  parse: (fields) => ({ ...fields }),
  stringify: (query) => query,
};

async function readSearches(home: string, subset: string, split: string) {
  const { queries } = await new HfDatasetLayout({
    subset,
    split,
    queries: everyField,
  }).readTopics(new DirFileSystem(join(home, 'output/agent-backlog-search')));
  return queries
    .values()
    .map(({ text, group, role, project, automated }) => ({
      text,
      group,
      role,
      project,
      automated,
    }))
    .toArray()
    .sort((one, other) => (String(one.text) < String(other.text) ? -1 : 1));
}

function readDuplicates(home: string, split: string) {
  return new HfDatasetLayout({ subset: 'duplicate', split }).read(
    new DirFileSystem(join(home, 'output/agent-backlog-duplicates')),
  );
}

async function hashFiles(folder: string): Promise<Record<string, string>> {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  const hashes: Record<string, string> = {};
  for (const file of files)
    hashes[file.slice(folder.length + 1)] = hash(
      'sha256',
      await readFile(file),
    );
  return hashes;
}

test('each search is a query of the subset of its flag, on the side of its session, with its project and whether it was automated', async () => {
  await using home = await draftHome();
  await runRefresh(home.path);

  await runDraft(home.path);

  assert.deepEqual(await readSearches(home.path, 'search', 'dev'), [
    {
      text: 'parquet',
      group: OTHER_DEV_SESSION,
      role: 'dev',
      project: 'work',
      automated: false,
    },
    {
      text: 'reaper',
      group: DEV_SESSION,
      role: 'dev',
      project: 'work',
      automated: false,
    },
    {
      text: 'release lock',
      group: DEV_SESSION,
      role: 'dev',
      project: 'work',
      automated: false,
    },
  ]);
  assert.deepEqual(await readSearches(home.path, 'search', 'test'), [
    {
      text: 'devbox timer',
      group: OTHER_TEST_SESSION,
      role: 'test',
      project: 'work',
      automated: false,
    },
    {
      text: 'warm start',
      group: TEST_SESSION,
      role: 'test',
      project: 'work',
      automated: false,
    },
  ]);
  assert.deepEqual(await readSearches(home.path, 'similar', 'dev'), [
    {
      text: 'sessions are lost after a restart',
      group: DEV_SESSION,
      role: 'dev',
      project: 'work',
      automated: false,
    },
  ]);
  assert.deepEqual(await readSearches(home.path, 'similar', 'test'), [
    {
      text: 'the index is built twice',
      group: TEST_SESSION,
      role: 'test',
      project: 'work',
      automated: false,
    },
  ]);
});

test('a duplicate pair is a query with its answer, whose text has no closing note', async () => {
  await using home = await draftHome();
  await runRefresh(home.path);

  await runDraft(home.path);

  const dev = await readDuplicates(home.path, 'dev');
  const held = await readDuplicates(home.path, 'test');
  assert.deepEqual([...dev.queries], [['4', 'Find an item']]);
  assert.deepEqual([...dev.qrels.case('4').expected], [['2', 1]]);
  assert.deepEqual([...held.queries], [['3', 'Order the results']]);
  assert.deepEqual([...held.qrels.case('3').expected], [['1', 1]]);
  assert.deepEqual(await held.corpus.get('1'), {
    title: 'Rank the backlog',
    text: 'Rank by score.\nMeasured on dev.',
  });
});

test('a run prints the queries of each split, the reasons of the queries left out, and each folder', async () => {
  await using home = await draftHome();
  await runRefresh(home.path);

  const lines = await runDraft(home.path);

  const expected = [
    'agent-backlog-search search dev: 3 queries',
    'agent-backlog-search search test: 2 queries',
    'agent-backlog-search similar dev: 1 queries',
    'agent-backlog-search similar test: 1 queries',
    'agent-backlog-search: output/agent-backlog-search',
    'agent-backlog-duplicates duplicate dev: 1 queries',
    'agent-backlog-duplicates duplicate test: 1 queries',
    'agent-backlog-duplicates gold_duplicates_queries answer_not_earlier: 1 left out',
    'agent-backlog-duplicates: output/agent-backlog-duplicates',
  ];
  assert.deepEqual(
    lines.filter((line) => expected.includes(line)),
    expected,
  );
});

test('two builds of the datasets from one point give equal files', async () => {
  await using home = await draftHome();
  await runRefresh(home.path);
  await runDraft(home.path);
  const folders = [
    'output/agent-backlog-search',
    'output/agent-backlog-duplicates',
  ].map((folder) => join(home.path, folder));
  const first = await Promise.all(folders.map(hashFiles));
  for (const folder of folders) await rm(folder, { recursive: true });

  await runDraft(home.path);

  const second = await Promise.all(folders.map(hashFiles));
  assert.ok(first.every((files) => 'release.lock.json' in files));
  assert.deepEqual(second, first);
});

test('a dataset that is refused leaves the other one written, and the run exits 1 with the reason', async () => {
  await using home = await draftHome();
  await runRefresh(home.path);
  await rm(join(home.path, 'releases/agent-backlog-search'), {
    recursive: true,
  });

  await assert.rejects(runDraft(home.path), {
    code: 1,
    stderr: /^agent-backlog-search: .*releases\/agent-backlog-search/m,
    stdout: /^agent-backlog-duplicates: output\/agent-backlog-duplicates$/m,
  });

  await assert.rejects(access(join(home.path, 'output/agent-backlog-search')), {
    code: 'ENOENT',
  });
  const { queries } = await readDuplicates(home.path, 'dev');
  assert.deepEqual([...queries], [['4', 'Find an item']]);
});
