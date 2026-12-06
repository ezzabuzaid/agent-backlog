import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';

import { cliUnderTest } from '../testing/cli-under-test.ts';

const CLI = cliUnderTest(import.meta.url);

// HOME points the CLI at a backlog in the test's own folder, and hides the
// login Keychain from security(1) and the systemd credential store from
// systemd-creds. The CLI gets no OPENROUTER_API_KEY and no
// CREDENTIALS_DIRECTORY, so no test reaches OpenRouter.
function agentBacklog(home: string, cwd: string, args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        name !== 'OPENROUTER_API_KEY' &&
        name !== 'AGENT_BACKLOG_URL' &&
        name !== 'CREDENTIALS_DIRECTORY',
    ),
  );
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--no-warnings', CLI, ...args],
    { cwd, env: { ...env, HOME: home }, encoding: 'utf8' },
  );
  return { status, stdout, stderr };
}

async function gitRepository(root: string, name: string) {
  const directory = join(root, name);
  await mkdir(directory);
  execFileSync('git', ['init', '--quiet'], { cwd: directory });
  return directory;
}

function add(home: string, cwd: string, title: string) {
  const added = agentBacklog(home, cwd, [
    'add',
    title,
    '--kind',
    'defect',
    '--work-type',
    'unplanned',
    '--json',
  ]);
  assert.equal(added.status, 0, added.stdout);
  return JSON.parse(added.stdout).id;
}

test('list --search lists the items of the search index with their filters', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const beta = await gitRepository(home, 'beta');
  const inAlpha = add(home, alpha, '@nx/dependency-checks errors in alpha');
  const inBeta = add(home, beta, '@nx/dependency-checks errors in beta');
  add(home, alpha, 'flaky reaper on CI');

  const everywhere = agentBacklog(home, alpha, [
    'list',
    '--all-repos',
    '--search',
    'dependency-checks',
    '--json',
  ]);
  const inRepository = agentBacklog(home, alpha, [
    'list',
    '--repo',
    'beta',
    '--search',
    'dependency-checks',
    '--json',
  ]);

  assert.equal(everywhere.status, 0, everywhere.stdout);
  assert.deepEqual(
    JSON.parse(everywhere.stdout)
      .map((item: { id: number }) => item.id)
      .sort(),
    [inAlpha, inBeta].sort(),
  );
  assert.deepEqual(
    JSON.parse(inRepository.stdout).map((item: { id: number }) => item.id),
    [inBeta],
  );
});

test('list --similar with no OpenRouter key fails and names every place for it', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  add(home, alpha, 'session ends after token expiry');

  const similar = agentBacklog(home, alpha, [
    'list',
    '--all-repos',
    '--similar',
    'user is signed out unexpectedly',
    '--json',
  ]);

  assert.equal(similar.status, 1);
  assert.equal(similar.stdout, '');
  assert.match(
    similar.stderr,
    /OPENROUTER_API_KEY.*security add-generic-password -s openrouter -a agent-backlog -w.*systemd-creds --user encrypt --name=openrouter\.agent-backlog - ~\/\.config\/credstore\.encrypted\/openrouter\.agent-backlog/,
  );
});

test('list refuses --search with --similar, and --limit without --similar or below 1', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');

  const both = agentBacklog(home, alpha, [
    'list',
    '--search',
    'docker',
    '--similar',
    'docker',
  ]);
  const limitAlone = agentBacklog(home, alpha, ['list', '--limit', '3']);
  const zero = agentBacklog(home, alpha, [
    'list',
    '--similar',
    'docker',
    '--limit',
    '0',
  ]);

  assert.equal(both.status, 1);
  assert.match(both.stdout, /Use either --search or --similar, not both\./);
  assert.equal(limitAlone.status, 1);
  assert.match(limitAlone.stdout, /--limit counts the items of --similar/);
  assert.equal(zero.status, 1);
  assert.match(zero.stdout, /--limit takes a positive whole number; got "0"\./);
});

test('list --search lists the best match first', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const medium = add(home, alpha, 'docker build fails on the arm64 runner');
  const best = add(home, alpha, 'docker docker');
  const worst = add(
    home,
    alpha,
    'docker build fails on the arm64 runner after the upgrade of the base image',
  );

  const found = agentBacklog(home, alpha, [
    'list',
    '--search',
    'docker',
    '--json',
  ]);

  assert.deepEqual(
    JSON.parse(found.stdout).map((item: { id: number }) => item.id),
    [best, medium, worst],
  );
});

test('list --ids lists the items of the ids in any repository and status, as list --json prints them, and leaves out ids that do not exist', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const beta = await gitRepository(home, 'beta');
  const inAlpha = add(home, alpha, 'flaky reaper on CI');
  const inBeta = add(home, beta, 'docker build fails on arm64');
  const unasked = add(home, alpha, 'slow typecheck');
  const done = agentBacklog(home, beta, ['done', String(inBeta), '--json']);
  assert.equal(done.status, 0, done.stderr);

  const listed = agentBacklog(home, alpha, [
    'list',
    '--ids',
    `${inAlpha},${inBeta},99999`,
    '--json',
  ]);
  const everything = agentBacklog(home, alpha, [
    'list',
    '--all-repos',
    '--json',
  ]);

  assert.equal(listed.status, 0, listed.stderr);
  const items: { id: number }[] = JSON.parse(listed.stdout);
  assert.deepEqual(
    items.map((item) => item.id).sort(),
    [inAlpha, inBeta].sort(),
  );
  assert.deepEqual(
    items.toSorted((left, right) => left.id - right.id),
    JSON.parse(everything.stdout)
      .filter((item: { id: number }) => item.id !== unasked)
      .toSorted(
        (left: { id: number }, right: { id: number }) => left.id - right.id,
      ),
  );
});

test('list --ids keeps only the ids within --repo and --status', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const beta = await gitRepository(home, 'beta');
  const openInAlpha = add(home, alpha, 'flaky reaper on CI');
  const doneInAlpha = add(home, alpha, 'slow typecheck');
  const openInBeta = add(home, beta, 'docker build fails on arm64');
  const done = agentBacklog(home, alpha, [
    'done',
    String(doneInAlpha),
    '--json',
  ]);
  assert.equal(done.status, 0, done.stderr);
  const ids = `${openInAlpha},${doneInAlpha},${openInBeta}`;

  const inBeta = agentBacklog(home, alpha, [
    'list',
    '--ids',
    ids,
    '--repo',
    'beta',
    '--json',
  ]);
  const open = agentBacklog(home, alpha, [
    'list',
    '--ids',
    ids,
    '--status',
    'open',
    '--json',
  ]);

  assert.deepEqual(
    JSON.parse(inBeta.stdout).map((item: { id: number }) => item.id),
    [openInBeta],
  );
  assert.deepEqual(
    JSON.parse(open.stdout)
      .map((item: { id: number }) => item.id)
      .sort(),
    [openInAlpha, openInBeta].sort(),
  );
});

test('list --ids with an id that is no positive whole number, a search or --session fails with one plain line on stderr', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');

  const notAnId = agentBacklog(home, alpha, [
    'list',
    '--ids',
    '12,#13',
    '--json',
  ]);
  const zero = agentBacklog(home, alpha, ['list', '--ids', '0', '--json']);
  const withSearch = agentBacklog(home, alpha, [
    'list',
    '--ids',
    '12',
    '--search',
    'docker',
    '--json',
  ]);
  const withSession = agentBacklog(home, alpha, [
    'list',
    '--ids',
    '12',
    '--session',
    'a-session',
    '--json',
  ]);

  for (const [run, message] of [
    [
      notAnId,
      '--ids takes positive item ids separated by commas; got "12,#13".\n',
    ],
    [zero, '--ids takes positive item ids separated by commas; got "0".\n'],
    [withSearch, 'Use either --ids or a search, not both.\n'],
    [withSession, 'Use either --session or --ids, not both.\n'],
  ] as const) {
    assert.deepEqual(
      { status: run.status, stdout: run.stdout, stderr: run.stderr },
      { status: 1, stdout: '', stderr: message },
    );
  }
});

test('list --json exits quietly with 141 when its reader closes the pipe early', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-epipe-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  add(home, alpha, 'a pipe reader that stops early');

  const child = spawn(
    process.execPath,
    ['--no-warnings', CLI, 'list', '--all-repos', '--json'],
    {
      cwd: alpha,
      env: { ...process.env, HOME: home, AGENT_BACKLOG_URL: undefined },
    },
  );
  child.stdout.destroy();
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  const [code] = await once(child, 'close');

  assert.equal(code, 141);
  assert.equal(stderr, '');
});
