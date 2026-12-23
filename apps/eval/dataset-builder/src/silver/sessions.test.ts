import assert from 'node:assert/strict';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { runRefresh } from '../testing/run-refresh.ts';

const FIRST = '7f1c2a90-0000-4000-8000-0000000000e1';
const SECOND = '7f1c2a90-0000-4000-8000-0000000000e2';
const THIRD = '7f1c2a90-0000-4000-8000-0000000000e3';
const FOURTH = '7f1c2a90-0000-4000-8000-0000000000e4';
const FIFTH = '7f1c2a90-0000-4000-8000-0000000000e5';
const SIXTH = '7f1c2a90-0000-4000-8000-0000000000e6';

type Session = {
  readonly id: string;
  readonly cwd: string;
  readonly entrypoint: 'cli' | 'sdk-cli';
};

// Copied from transcript() of searches.test.ts; this copy takes the folder and
// the entrypoint, and writes the first entry only. #9556 extracts every copy.
function transcript({ id: session, cwd, entrypoint }: Session): string {
  const entry = {
    isSidechain: false,
    userType: 'external',
    entrypoint,
    cwd,
    sessionId: session,
    version: '2.1.332',
    timestamp: '2026-12-18T09:00:00.000Z',
    parentUuid: null,
    type: 'user',
    uuid: 'u-typed',
    message: { role: 'user', content: 'find the item' },
    origin: { kind: 'human' },
    promptSource: 'typed',
  };
  return JSON.stringify(entry) + '\n';
}

// Copied from build() of searches.test.ts; this copy reads the sessions.
async function build(folder: string, sessions: readonly Session[]) {
  const modified = new Date(Date.now() - 86_400_000);
  for (const session of sessions) {
    const file = join(
      folder,
      '.claude',
      'projects',
      '-work',
      `${session.id}.jsonl`,
    );
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, transcript(session));
    await utimes(file, modified, modified);
  }

  new BacklogRepository(join(folder, '.agent-backlog')).close();
  await runRefresh(folder);

  using database = open(join(folder, 'output/warehouse.sqlite'), {
    readOnly: true,
  });
  return database
    .prepare('SELECT * FROM silver_sessions ORDER BY session_id')
    .all()
    .map((row) => ({ ...row }));
}

test('the project of a session is the name of its folder, of the repository for a worktree, zukhruf for mutex, and NULL for the root folder and a home folder', async () => {
  await using folder = await new TemporaryFiles().directory('sessions-');

  const sessions = await build(folder.path, [
    { id: FIRST, cwd: '/work/agent-backlog', entrypoint: 'cli' },
    {
      id: SECOND,
      cwd: '/work/meddit/.claude/worktrees/fix-login',
      entrypoint: 'cli',
    },
    { id: THIRD, cwd: '/work/mutex', entrypoint: 'cli' },
    { id: FOURTH, cwd: '/', entrypoint: 'cli' },
    { id: FIFTH, cwd: '/Users/someone', entrypoint: 'cli' },
    { id: SIXTH, cwd: '/home/someone', entrypoint: 'cli' },
  ]);

  assert.deepEqual(
    sessions.map(({ session_id, project }) => ({ session_id, project })),
    [
      { session_id: FIRST, project: 'agent-backlog' },
      { session_id: SECOND, project: 'meddit' },
      { session_id: THIRD, project: 'zukhruf' },
      { session_id: FOURTH, project: null },
      { session_id: FIFTH, project: null },
      { session_id: SIXTH, project: null },
    ],
  );
});

test('a headless session is automated, and a session that a person typed in is not', async () => {
  await using folder = await new TemporaryFiles().directory('sessions-');

  const sessions = await build(folder.path, [
    { id: FIRST, cwd: '/work', entrypoint: 'cli' },
    { id: SECOND, cwd: '/work', entrypoint: 'sdk-cli' },
  ]);

  assert.deepEqual(sessions, [
    { session_id: FIRST, project: 'work', automated: 0 },
    { session_id: SECOND, project: 'work', automated: 1 },
  ]);
});
