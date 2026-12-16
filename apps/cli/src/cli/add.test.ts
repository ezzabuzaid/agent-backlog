import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readdir, realpath, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { cliUnderTest } from '../testing/cli-under-test.ts';

const CLI = cliUnderTest(import.meta.url);

// HOME points the CLI at a backlog database inside the test's own folder.
// The CLI runs as the Claude Code session of `session`, or outside Claude Code
// without it, never as the session that runs the tests.
function agentBacklog(
  home: string,
  cwd: string,
  args: string[],
  session?: string,
) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        name !== 'CLAUDE_CODE_SESSION_ID' && name !== 'AGENT_BACKLOG_URL',
    ),
  );
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--no-warnings', CLI, ...args],
    {
      cwd,
      env: {
        ...env,
        HOME: home,
        ...(session === undefined ? {} : { CLAUDE_CODE_SESSION_ID: session }),
      },
      encoding: 'utf8',
    },
  );
  return { status, stdout, stderr };
}

async function gitRepository(root: string, name: string) {
  const directory = join(root, name);
  await mkdir(directory);
  execFileSync('git', ['init', '--quiet'], { cwd: directory });
  return directory;
}

test('add --repo with an unknown repository fails and files nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');

  const added = agentBacklog(root, beta, [
    'add',
    'meant for alpha',
    '--repo',
    'alpha',
    '--kind',
    'defect',
    '--work-type',
    'unplanned',
    '--json',
  ]);

  assert.deepEqual(
    { ...added, stderr: JSON.parse(added.stderr) },
    {
      status: 1,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'repository_not_found',
        message: 'Repository "alpha" was not found.',
        data: {},
        next: [{ command: 'agent-backlog repos', argv: ['repos'] }],
      },
    },
  );
  const items = agentBacklog(root, beta, ['list', '--all-repos', '--json']);
  assert.deepEqual(JSON.parse(items.stdout), []);
});

test('add --repo files the item under the named repository, not the working directory', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');
  const beta = await gitRepository(root, 'beta');
  agentBacklog(root, alpha, ['list', '--json']);

  const added = agentBacklog(root, beta, [
    'add',
    'meant for alpha',
    '--repo',
    'alpha',
    '--kind',
    'defect',
    '--work-type',
    'unplanned',
    '--json',
  ]);

  assert.equal(added.status, 0);
  assert.equal(JSON.parse(added.stdout).repositoryName, 'alpha');
  const items = agentBacklog(root, beta, ['list', '--all-repos', '--json']);
  assert.deepEqual(
    JSON.parse(items.stdout).map(
      (item: { repositoryName: string; title: string }) => [
        item.repositoryName,
        item.title,
      ],
    ),
    [['alpha', 'meant for alpha']],
  );
});

test('update --repo moves the item to the named repository', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');
  const beta = await gitRepository(root, 'beta');
  agentBacklog(root, alpha, ['list', '--json']);
  const added = agentBacklog(root, beta, [
    'add',
    'belongs in alpha',
    '-k',
    'debt',
    '-w',
    'internal',
    '--json',
  ]);
  const { id } = JSON.parse(added.stdout);

  const moved = agentBacklog(root, beta, [
    'update',
    String(id),
    '--repo',
    'alpha',
    '--json',
  ]);

  assert.equal(moved.status, 0);
  assert.equal(JSON.parse(moved.stdout).repositoryName, 'alpha');
  const inBeta = agentBacklog(root, beta, ['list', '--json']);
  assert.deepEqual(JSON.parse(inBeta.stdout), []);
  const inAlpha = agentBacklog(root, alpha, ['list', '--json']);
  assert.deepEqual(
    JSON.parse(inAlpha.stdout).map((item: { id: number }) => item.id),
    [id],
  );
});

test('update --repo with an unknown repository fails and leaves the item where it was', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const added = agentBacklog(root, beta, [
    'add',
    'stays in beta',
    '-k',
    'debt',
    '-w',
    'internal',
    '--json',
  ]);
  const { id } = JSON.parse(added.stdout);

  const moved = agentBacklog(root, beta, [
    'update',
    String(id),
    '--repo',
    'gamma',
    '--json',
  ]);

  assert.deepEqual(
    { ...moved, stderr: JSON.parse(moved.stderr) },
    {
      status: 1,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'repository_not_found',
        message: 'Repository "gamma" was not found.',
        data: {},
        next: [{ command: 'agent-backlog repos', argv: ['repos'] }],
      },
    },
  );
  const shown = agentBacklog(root, beta, ['show', String(id), '--json']);
  assert.equal(JSON.parse(shown.stdout).repositoryName, 'beta');
});

test('repos move points a repository at its moved folder, keeping its id and items', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');
  const added = agentBacklog(root, alpha, [
    'add',
    'survives the move',
    '-k',
    'debt',
    '-w',
    'internal',
    '--json',
  ]);
  const { id, repositoryId } = JSON.parse(added.stdout);
  const moved = join(root, 'alpha-moved');
  await rename(alpha, moved);
  agentBacklog(root, moved, ['list', '--json']);

  const result = agentBacklog(root, moved, [
    'repos',
    'move',
    'alpha',
    moved,
    '--json',
  ]);

  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.deepEqual(
    [summary.id, summary.name, summary.gitCommonDirectory, summary.totalCount],
    [repositoryId, 'alpha-moved', await realpath(join(moved, '.git')), 1],
  );
  const listed = agentBacklog(root, moved, ['list', '--json']);
  assert.deepEqual(
    JSON.parse(listed.stdout).map((item: { id: number }) => item.id),
    [id],
  );
  const repos = agentBacklog(root, moved, ['repos', '--json']);
  assert.deepEqual(
    JSON.parse(repos.stdout).map((repo: { id: number }) => repo.id),
    [repositoryId],
  );
});

test('repos move to a re-cloned folder that never ran a command keeps the items', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');
  const added = agentBacklog(root, alpha, [
    'add',
    'survives the clone',
    '-k',
    'debt',
    '-w',
    'internal',
    '--json',
  ]);
  const { id } = JSON.parse(added.stdout);
  const clone = await gitRepository(root, 'alpha-clone');

  const result = agentBacklog(root, root, [
    'repos',
    'move',
    'alpha',
    'alpha-clone',
    '--json',
  ]);

  assert.equal(result.status, 0, result.stderr);
  const listed = agentBacklog(root, clone, ['list', '--json']);
  assert.deepEqual(
    JSON.parse(listed.stdout).map((item: { id: number }) => item.id),
    [id],
  );
});

test('repos move refuses a folder whose repository holds items, and changes nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');
  const beta = await gitRepository(root, 'beta');
  for (const [directory, title] of [
    [alpha, 'in alpha'],
    [beta, 'in beta'],
  ] as const) {
    agentBacklog(root, directory, [
      'add',
      title,
      '-k',
      'debt',
      '-w',
      'internal',
      '--json',
    ]);
  }
  const before = agentBacklog(root, root, ['repos', '--json']).stdout;
  const betaId = JSON.parse(before).find(
    (repo: { name: string }) => repo.name === 'beta',
  ).id;

  const result = agentBacklog(root, root, [
    'repos',
    'move',
    'alpha',
    beta,
    '--json',
  ]);

  const gitCommonDirectory = await realpath(join(beta, '.git'));
  assert.deepEqual(
    { ...result, stderr: JSON.parse(result.stderr) },
    {
      status: 1,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'repository_not_empty',
        message: `The folder is already repository "beta" (#${betaId}) at ${gitCommonDirectory}, which holds 1 item; move or remove them first.`,
        data: {
          repository: { id: betaId, name: 'beta', gitCommonDirectory },
          itemCount: 1,
          cleanConditionCount: 0,
        },
        next: [
          {
            command: `agent-backlog list --repo ${betaId}`,
            argv: ['list', '--repo', String(betaId)],
          },
        ],
      },
    },
  );
  assert.equal(agentBacklog(root, root, ['repos', '--json']).stdout, before);
});

test('repos move to a folder that is no Git checkout fails and changes nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');
  agentBacklog(root, alpha, ['list', '--json']);
  const plain = join(root, 'plain');
  await mkdir(plain);
  const before = agentBacklog(root, root, ['repos', '--json']).stdout;

  const result = agentBacklog(root, root, [
    'repos',
    'move',
    'alpha',
    plain,
    '--json',
  ]);

  assert.deepEqual(
    { ...result, stderr: JSON.parse(result.stderr) },
    {
      status: 2,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'invalid_arguments',
        message: `"${plain}" is not a Git checkout.`,
        data: { fields: ['<new folder>'] },
        next: [],
      },
    },
  );
  assert.equal(agentBacklog(root, root, ['repos', '--json']).stdout, before);
});

test('add without --repo files the item under the working directory repository', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');

  const added = agentBacklog(root, beta, [
    'add',
    'found in beta',
    '--kind',
    'debt',
    '--work-type',
    'internal',
    '--json',
  ]);

  assert.equal(added.status, 0);
  assert.equal(JSON.parse(added.stdout).repositoryName, 'beta');
});

const writes = (stdout: string) =>
  JSON.parse(stdout).map(
    (item: { id: number; sessionEvents: { action: string }[] }) => [
      item.id,
      item.sessionEvents.map((event) => event.action),
    ],
  );

test('add in a Claude Code session records an add event, and list --session lists the item with it', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');

  const added = agentBacklog(
    root,
    beta,
    ['add', 'found by session A', '-k', 'debt', '-w', 'internal', '--json'],
    'session-a',
  );

  assert.equal(added.status, 0);
  const listed = agentBacklog(
    root,
    beta,
    ['list', '--session', 'session-a', '--all-repos', '--json'],
    'session-a',
  );
  assert.equal(listed.status, 0);
  const [item] = JSON.parse(listed.stdout);
  assert.equal(item.title, 'found by session A');
  assert.deepEqual(writes(listed.stdout), [
    [JSON.parse(added.stdout).id, ['add']],
  ]);
  assert.equal(typeof item.sessionEvents[0].atMs, 'number');
});

test('each write command in a session records its event, in the order they ran', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const run = (args: string[]) => agentBacklog(root, beta, args, 'session-a');
  const { id } = JSON.parse(
    run([
      'add',
      'worked on by session A',
      '-k',
      'debt',
      '-w',
      'internal',
      '--json',
    ]).stdout,
  );
  const item = String(id);

  const updated = run(['update', item, '--title', 'renamed', '--json']);
  const waited = run(['wait', item, '--until', 'a third consumer', '--json']);
  const [until] = JSON.parse(waited.stdout).conditions;
  const met = run(['met', String(until.id), '--note', 'it came', '--json']);
  const asked = run(['ask', item, 'Now or later?', '--json']);
  const decided = run(['decide', item, 'Now', '--json']);
  const done = run(['done', item, '--json']);
  const reopened = run(['reopen', item, '--json']);

  assert.deepEqual(
    [updated, waited, met, asked, decided, done, reopened].map(
      (result) => result.status,
    ),
    [0, 0, 0, 0, 0, 0, 0],
  );
  const listed = run(['list', '--session', 'session-a', '--json']);
  assert.deepEqual(writes(listed.stdout), [
    [id, ['add', 'update', 'wait', 'met', 'ask', 'decide', 'done', 'reopen']],
  ]);
});

test('remove in a session removes an item that has events, and list --session no longer lists it', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const run = (args: string[]) => agentBacklog(root, beta, args, 'session-a');
  const { id: removed } = JSON.parse(
    run(['add', 'filed by mistake', '-k', 'debt', '-w', 'internal', '--json'])
      .stdout,
  );
  const { id: kept } = JSON.parse(
    run(['add', 'still wanted', '-k', 'debt', '-w', 'internal', '--json'])
      .stdout,
  );

  const result = run(['remove', String(removed), '--yes', '--json']);

  assert.equal(result.status, 0, result.stdout);
  const listed = run(['list', '--session', 'session-a', '--json']);
  assert.deepEqual(writes(listed.stdout), [[kept, ['add']]]);
});

test('writes outside a Claude Code session record no event, and list --session lists nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');

  const added = agentBacklog(root, beta, [
    'add',
    'filed by a person',
    '-k',
    'debt',
    '-w',
    'internal',
    '--json',
  ]);
  const { id } = JSON.parse(added.stdout);
  agentBacklog(root, beta, ['update', String(id), '--title', 'x', '--json']);
  agentBacklog(root, beta, ['done', String(id), '--json']);

  const listed = agentBacklog(root, beta, [
    'list',
    '--session',
    'session-a',
    '--all-repos',
    '--json',
  ]);
  assert.equal(listed.status, 0);
  assert.deepEqual(JSON.parse(listed.stdout), []);
  // No command lists the events of every session, so the test reads the
  // table: a write without the variable must leave no event under any name.
  using database = open(join(root, '.agent-backlog', 'backlog.sqlite'), {
    readOnly: true,
  });
  assert.deepEqual(
    {
      ...database.prepare('SELECT count(*) AS events FROM item_events').get(),
    },
    { events: 0 },
  );
});

test("an item that two sessions write is listed for each, with only that session's events", async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const { id: shared } = JSON.parse(
    agentBacklog(
      root,
      beta,
      ['add', 'shared item', '-k', 'debt', '-w', 'internal', '--json'],
      'session-a',
    ).stdout,
  );
  const { id: own } = JSON.parse(
    agentBacklog(
      root,
      beta,
      ['add', 'only session A', '-k', 'debt', '-w', 'internal', '--json'],
      'session-a',
    ).stdout,
  );

  agentBacklog(root, beta, ['done', String(shared), '--json'], 'session-b');

  const listOf = (session: string) =>
    writes(
      agentBacklog(
        root,
        beta,
        ['list', '--session', session, '--json'],
        session,
      ).stdout,
    ).sort(([a]: [number], [b]: [number]) => a - b);
  assert.deepEqual(listOf('session-a'), [
    [shared, ['add']],
    [own, ['add']],
  ]);
  assert.deepEqual(listOf('session-b'), [[shared, ['done']]]);
});

test('a failed command with --json writes its error as one JSON line on stderr and nothing on stdout', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');

  const shown = agentBacklog(root, alpha, ['show', '424242', '--json']);

  assert.deepEqual(
    {
      ...shown,
      stderr: shown.stderr.split('\n').map((line) => line && JSON.parse(line)),
    },
    {
      status: 1,
      stdout: '',
      stderr: [
        {
          status: 'error',
          reason: 'item_not_found',
          message: 'Backlog item #424242 was not found.',
          data: {},
          next: [{ command: 'agent-backlog list', argv: ['list'] }],
        },
        '',
      ],
    },
  );
});

test('add with an unknown kind fails, names the valid kinds and files nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');

  const added = agentBacklog(root, alpha, [
    'add',
    'a bogus kind',
    '--kind',
    'bogus',
    '--work-type',
    'internal',
    '--json',
  ]);

  assert.deepEqual(
    { ...added, stderr: JSON.parse(added.stderr) },
    {
      status: 2,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'invalid_arguments',
        message:
          'Unknown kind "bogus". Valid kinds: feature, defect, risk, debt.',
        data: { fields: ['--kind'] },
        next: [],
      },
    },
  );
  const items = agentBacklog(root, alpha, ['list', '--all-repos', '--json']);
  assert.deepEqual(JSON.parse(items.stdout), []);
});

test('add with an unknown work type fails, names the valid work types and files nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');

  const added = agentBacklog(root, alpha, [
    'add',
    'a bogus work type',
    '--kind',
    'feature',
    '--work-type',
    'bogus',
    '--json',
  ]);

  assert.deepEqual(
    { ...added, stderr: JSON.parse(added.stderr) },
    {
      status: 2,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'invalid_arguments',
        message:
          'Unknown work type "bogus". Valid work types: business, internal, change, unplanned.',
        data: { fields: ['--work-type'] },
        next: [],
      },
    },
  );
  const items = agentBacklog(root, alpha, ['list', '--all-repos', '--json']);
  assert.deepEqual(JSON.parse(items.stdout), []);
});

test('list with an unknown status fails and names the valid statuses', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');

  const listed = agentBacklog(root, alpha, [
    'list',
    '--status',
    'bogus',
    '--json',
  ]);

  assert.deepEqual(
    { ...listed, stderr: JSON.parse(listed.stderr) },
    {
      status: 2,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'invalid_arguments',
        message: 'Unknown status "bogus". Valid statuses: open, done.',
        data: { fields: ['--status'] },
        next: [],
      },
    },
  );
});

test('a run stores the compiled code of its modules in the compile cache of its temporary folder', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        name !== 'NODE_COMPILE_CACHE' && name !== 'NODE_DISABLE_COMPILE_CACHE',
    ),
  );

  const { status, stderr } = spawnSync(
    process.execPath,
    ['--no-warnings', CLI, '--help'],
    {
      env: { ...env, HOME: folder.path, TMPDIR: folder.path },
      encoding: 'utf8',
    },
  );

  assert.deepEqual({ status, stderr }, { status: 0, stderr: '' });
  const cached = await readdir(join(folder.path, 'node-compile-cache'), {
    recursive: true,
  });
  assert.ok(cached.length > 0);
});
