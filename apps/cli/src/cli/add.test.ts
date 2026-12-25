import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, realpath, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { stripVTControlCharacters } from 'node:util';

import { TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';
import { open } from '@zukhruf/sqlite-open';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import {
  conditionsResult,
  errorResult,
  itemResult,
  itemsResult,
  parseJson,
  relinkResult,
  repositoriesResult,
  sessionItemsResult,
} from '../testing/cli-results.ts';
import { cliUnderTest } from '../testing/tested-cli.ts';

const CLI = cliUnderTest(import.meta.url);

// HOME points the CLI at a backlog database inside the test's own folder.
// The CLI runs as the Claude Code session of `session`, or outside Claude Code
// without it, never as the session that runs the tests.
async function agentBacklog(
  home: string,
  cwd: string,
  args: string[],
  session?: string,
) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        name !== 'CLAUDE_CODE_SESSION_ID' &&
        name !== 'AGENT_BACKLOG_URL' &&
        name !== 'OPENROUTER_API_KEY',
    ),
  );
  const {
    exitCode: status,
    stdout,
    stderr,
  } = await new Command(process.execPath, ['--no-warnings', CLI, ...args], {
    cwd,
    env: {
      ...env,
      HOME: home,
      ...(session === undefined ? {} : { CLAUDE_CODE_SESSION_ID: session }),
    },
    clock: globalThis,
  }).run();
  return { status, stdout, stderr };
}

// A read registers no repository, so an item filed and deleted there leaves
// the repository registered with no item.
async function register(root: string, cwd: string) {
  const created = await agentBacklog(root, cwd, [
    'items',
    'create',
    '--title',
    'registers the repository',
    '--kind',
    'debt',
    '--work-type',
    'internal',
    '--json',
  ]);
  assert.equal(created.status, 0, created.stderr);
  const deleted = await agentBacklog(root, cwd, [
    'items',
    'delete',
    String(itemResult.parse(JSON.parse(created.stdout)).item.id),
    '--yes',
    '--json',
  ]);
  assert.equal(deleted.status, 0, deleted.stderr);
}

async function gitRepository(root: string, name: string) {
  const directory = join(root, name);
  await mkdir(directory);
  execFileSync('git', ['init', '--quiet'], { cwd: directory });
  return directory;
}

test('items create --repository with an unknown repository fails and files nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');

  const added = await agentBacklog(root, beta, [
    'items',
    'create',
    '--title',
    'meant for alpha',
    '--repository',
    'alpha',
    '--kind',
    'defect',
    '--work-type',
    'unplanned',
    '--json',
  ]);

  assert.deepEqual(
    { ...added, stderr: parseJson(added.stderr) },
    {
      status: 1,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'repository_not_found',
        message: 'Repository "alpha" was not found.',
        data: {},
        next: [
          { command: 'agent-backlog repos list', argv: ['repos', 'list'] },
        ],
      },
    },
  );
  const items = await agentBacklog(root, beta, [
    'items',
    'list',
    '--all',
    '--json',
  ]);
  assert.deepEqual(itemsResult.parse(JSON.parse(items.stdout)).items, []);
});

test('items create --repository files the item under the named repository, not the working directory', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');
  const beta = await gitRepository(root, 'beta');
  await register(root, alpha);

  const added = await agentBacklog(root, beta, [
    'items',
    'create',
    '--title',
    'meant for alpha',
    '--repository',
    'alpha',
    '--kind',
    'defect',
    '--work-type',
    'unplanned',
    '--json',
  ]);

  assert.equal(added.status, 0);
  assert.equal(
    itemResult.parse(JSON.parse(added.stdout)).item.repositoryName,
    'alpha',
  );
  const items = await agentBacklog(root, beta, [
    'items',
    'list',
    '--all',
    '--json',
  ]);
  assert.deepEqual(
    itemsResult
      .parse(JSON.parse(items.stdout))
      .items.map((item) => [item.repositoryName, item.title]),
    [['alpha', 'meant for alpha']],
  );
});

test('items update --repository moves the item to the named repository', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');
  const beta = await gitRepository(root, 'beta');
  await register(root, alpha);
  const added = await agentBacklog(root, beta, [
    'items',
    'create',
    '--title',
    'belongs in alpha',
    '--kind',
    'debt',
    '--work-type',
    'internal',
    '--json',
  ]);
  const { id } = itemResult.parse(JSON.parse(added.stdout)).item;

  const moved = await agentBacklog(root, beta, [
    'items',
    'update',
    String(id),
    '--repository',
    'alpha',
    '--json',
  ]);

  assert.equal(moved.status, 0);
  assert.equal(
    itemResult.parse(JSON.parse(moved.stdout)).item.repositoryName,
    'alpha',
  );
  const inBeta = await agentBacklog(root, beta, ['items', 'list', '--json']);
  assert.deepEqual(itemsResult.parse(JSON.parse(inBeta.stdout)).items, []);
  const inAlpha = await agentBacklog(root, alpha, ['items', 'list', '--json']);
  assert.deepEqual(
    itemsResult.parse(JSON.parse(inAlpha.stdout)).items.map((item) => item.id),
    [id],
  );
});

test('items update --repository with an unknown repository fails and leaves the item where it was', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const added = await agentBacklog(root, beta, [
    'items',
    'create',
    '--title',
    'stays in beta',
    '--kind',
    'debt',
    '--work-type',
    'internal',
    '--json',
  ]);
  const { id } = itemResult.parse(JSON.parse(added.stdout)).item;

  const moved = await agentBacklog(root, beta, [
    'items',
    'update',
    String(id),
    '--repository',
    'gamma',
    '--json',
  ]);

  assert.deepEqual(
    { ...moved, stderr: parseJson(moved.stderr) },
    {
      status: 1,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'repository_not_found',
        message: 'Repository "gamma" was not found.',
        data: {},
        next: [
          { command: 'agent-backlog repos list', argv: ['repos', 'list'] },
        ],
      },
    },
  );
  const shown = await agentBacklog(root, beta, [
    'items',
    'inspect',
    String(id),
    '--json',
  ]);
  assert.equal(
    itemResult.parse(JSON.parse(shown.stdout)).item.repositoryName,
    'beta',
  );
});

test('repos relink points a repository at its moved folder, keeping its id and items', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');
  const added = await agentBacklog(root, alpha, [
    'items',
    'create',
    '--title',
    'survives the move',
    '--kind',
    'debt',
    '--work-type',
    'internal',
    '--json',
  ]);
  const { id, repositoryId } = itemResult.parse(JSON.parse(added.stdout)).item;
  const moved = join(root, 'alpha-moved');
  await rename(alpha, moved);
  await register(root, moved);

  const unconfirmed = await agentBacklog(root, moved, [
    'repos',
    'relink',
    'alpha',
    '--path',
    moved,
    '--json',
  ]);
  const result = await agentBacklog(root, moved, [
    'repos',
    'relink',
    'alpha',
    '--path',
    moved,
    '--yes',
    '--json',
  ]);

  // The relink deletes the empty repository registered at the moved folder,
  // so it needs --yes.
  assert.equal(
    errorResult.parse(JSON.parse(unconfirmed.stderr)).reason,
    'confirmation_required',
  );
  assert.equal(result.status, 0, result.stderr);
  const {
    repository: summary,
    deletedRepository,
    outcome,
  } = relinkResult.parse(JSON.parse(result.stdout));
  assert.deepEqual(
    [summary.id, summary.name, summary.gitCommonDirectory, summary.totalCount],
    [repositoryId, 'alpha-moved', await realpath(join(moved, '.git')), 1],
  );
  assert.deepEqual(
    [outcome, deletedRepository.name, deletedRepository.totalCount],
    ['relinked', 'alpha-moved', 0],
  );
  const listed = await agentBacklog(root, moved, ['items', 'list', '--json']);
  assert.deepEqual(
    itemsResult.parse(JSON.parse(listed.stdout)).items.map((item) => item.id),
    [id],
  );
  const repos = await agentBacklog(root, moved, ['repos', '--json']);
  assert.deepEqual(
    repositoriesResult
      .parse(JSON.parse(repos.stdout))
      .repositories.map((repo) => repo.id),
    [repositoryId],
  );
});

test('repos relink to a re-cloned folder that never ran a command keeps the items', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');
  const added = await agentBacklog(root, alpha, [
    'items',
    'create',
    '--title',
    'survives the clone',
    '--kind',
    'debt',
    '--work-type',
    'internal',
    '--json',
  ]);
  const { id } = itemResult.parse(JSON.parse(added.stdout)).item;
  const clone = await gitRepository(root, 'alpha-clone');

  const result = await agentBacklog(root, root, [
    'repos',
    'relink',
    'alpha',
    '--path',
    'alpha-clone',
    '--json',
  ]);

  assert.equal(result.status, 0, result.stderr);
  const listed = await agentBacklog(root, clone, ['items', 'list', '--json']);
  assert.deepEqual(
    itemsResult.parse(JSON.parse(listed.stdout)).items.map((item) => item.id),
    [id],
  );
});

const databaseFile = (root: string) =>
  join(root, '.agent-backlog', 'backlog.sqlite');

// No command shows the text an item was filed with, so the tests read the file.
function filedItems(root: string) {
  using database = open(databaseFile(root), { readOnly: true });
  return database
    .prepare(
      `SELECT item_id, repository_id, title, description FROM filed_items
       ORDER BY item_id`,
    )
    .all()
    .map((row) => ({ ...row }));
}

test('repos relink to a re-cloned folder whose item was moved out keeps the text the item was filed with, under the repository that stays, and leaves the items filed elsewhere', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');
  await register(root, alpha);
  const beta = await gitRepository(root, 'beta');
  const elsewhere = itemResult.parse(
    JSON.parse(
      (
        await agentBacklog(root, beta, [
          'items',
          'create',
          '--title',
          'filed in beta',
          '--kind',
          'debt',
          '--work-type',
          'internal',
          '--json',
        ])
      ).stdout,
    ),
  ).item;
  const clone = await gitRepository(root, 'alpha-clone');
  const added = await agentBacklog(root, clone, [
    'items',
    'create',
    '--title',
    'filed in the clone',
    '--description',
    'seen after the clone',
    '--kind',
    'debt',
    '--work-type',
    'internal',
    '--json',
  ]);
  const { id } = itemResult.parse(JSON.parse(added.stdout)).item;
  const moved = await agentBacklog(root, clone, [
    'items',
    'update',
    String(id),
    '--repository',
    'alpha',
    '--json',
  ]);
  const { repositoryId: kept } = itemResult.parse(
    JSON.parse(moved.stdout),
  ).item;

  const result = await agentBacklog(root, clone, [
    'repos',
    'relink',
    'alpha',
    '--path',
    clone,
    '--yes',
    '--json',
  ]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    relinkResult.parse(JSON.parse(result.stdout)).repository.id,
    kept,
  );
  assert.deepEqual(filedItems(root), [
    {
      item_id: elsewhere.id,
      repository_id: elsewhere.repositoryId,
      title: 'filed in beta',
      description: '',
    },
    {
      item_id: id,
      repository_id: kept,
      title: 'filed in the clone',
      description: 'seen after the clone',
    },
  ]);
});

test('an item keeps the title, description and repository it was filed with after each of them is updated', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');
  const beta = await gitRepository(root, 'beta');
  await register(root, alpha);
  const added = await agentBacklog(root, beta, [
    'items',
    'create',
    '--title',
    'login fails',
    '--description',
    'the first words',
    '--kind',
    'defect',
    '--work-type',
    'unplanned',
    '--json',
  ]);
  const { id, repositoryId } = itemResult.parse(JSON.parse(added.stdout)).item;

  const updated = await agentBacklog(root, beta, [
    'items',
    'update',
    String(id),
    '--title',
    'login fails after a token refresh',
    '--description',
    'the words after the diagnosis',
    '--repository',
    'alpha',
    '--json',
  ]);

  assert.equal(updated.status, 0, updated.stderr);
  const { item } = itemResult.parse(JSON.parse(updated.stdout));
  assert.deepEqual(
    [item.title, item.repositoryName],
    ['login fails after a token refresh', 'alpha'],
  );
  assert.deepEqual(filedItems(root), [
    {
      item_id: id,
      repository_id: repositoryId,
      title: 'login fails',
      description: 'the first words',
    },
  ]);
});

test('the database refuses an update of the item or the text of a filed item, the delete of a repository that an item was filed in, and a drop of the items while one has its filed text', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');
  const beta = await gitRepository(root, 'beta');
  await register(root, alpha);
  const added = await agentBacklog(root, beta, [
    'items',
    'create',
    '--title',
    'filed once',
    '--kind',
    'debt',
    '--work-type',
    'internal',
    '--json',
  ]);
  const { id, repositoryId } = itemResult.parse(JSON.parse(added.stdout)).item;
  await agentBacklog(root, beta, [
    'items',
    'update',
    String(id),
    '--repository',
    'alpha',
    '--json',
  ]);
  const filed = filedItems(root);

  // No command makes these writes, so the test makes them on the file.
  using database = open(databaseFile(root));
  const refused =
    /an update cannot change the item or the text of a filed item/;
  assert.throws(() => {
    database.exec(`UPDATE filed_items SET title = 'rewritten'`);
  }, refused);
  assert.throws(() => {
    database.exec(`UPDATE filed_items SET description = 'rewritten'`);
  }, refused);
  assert.throws(() => {
    database.exec('UPDATE filed_items SET item_id = item_id + 1');
  }, refused);
  assert.throws(() => {
    database.exec('UPDATE filed_items SET rowid = rowid + 1');
  }, refused);
  assert.throws(() => {
    database.exec('DROP TABLE backlog_items');
  }, /FOREIGN KEY constraint failed/);
  assert.throws(() => {
    database.prepare('DELETE FROM repositories WHERE id = ?').run(repositoryId);
  }, /FOREIGN KEY constraint failed/);
  assert.deepEqual(filedItems(root), filed);
});

test('items delete also deletes the text the item was filed with', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const [stays, goes] = await Array.fromAsync(
    ['stays', 'goes'],
    async (title) =>
      itemResult.parse(
        JSON.parse(
          (
            await agentBacklog(root, beta, [
              'items',
              'create',
              '--title',
              title,
              '--kind',
              'debt',
              '--work-type',
              'internal',
              '--json',
            ])
          ).stdout,
        ),
      ).item.id,
  );

  const deleted = await agentBacklog(root, beta, [
    'items',
    'delete',
    String(goes),
    '--yes',
    '--json',
  ]);

  assert.equal(deleted.status, 0, deleted.stderr);
  assert.deepEqual(
    filedItems(root).map((row) => [row['item_id'], row['title']]),
    [[stays, 'stays']],
  );
});

test('an items delete that is refused, as another item waits on the item, keeps the text the item was filed with', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const create = async (title: string, ...options: string[]) =>
    itemResult.parse(
      JSON.parse(
        (
          await agentBacklog(root, beta, [
            'items',
            'create',
            '--title',
            title,
            '--kind',
            'debt',
            '--work-type',
            'internal',
            ...options,
            '--json',
          ])
        ).stdout,
      ),
    ).item.id;
  const blocking = await create('comes first');
  await create('comes second', '--blocked-by', String(blocking));
  const filed = filedItems(root);

  const refused = await agentBacklog(root, beta, [
    'items',
    'delete',
    String(blocking),
    '--yes',
    '--json',
  ]);

  assert.equal(
    errorResult.parse(JSON.parse(refused.stderr)).reason,
    'item_has_dependents',
  );
  assert.deepEqual(
    filed.map((row) => row['title']),
    ['comes first', 'comes second'],
  );
  assert.deepEqual(filedItems(root), filed);
});

test('repos relink refuses a folder whose repository holds items, and changes nothing', async () => {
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
    await agentBacklog(root, directory, [
      'items',
      'create',
      '--title',
      title,
      '--kind',
      'debt',
      '--work-type',
      'internal',
      '--json',
    ]);
  }
  const before = (await agentBacklog(root, root, ['repos', '--json'])).stdout;
  const registered = repositoriesResult
    .parse(JSON.parse(before))
    .repositories.find((repo) => repo.name === 'beta');
  assert.ok(registered);
  const betaId = registered.id;

  const result = await agentBacklog(root, root, [
    'repos',
    'relink',
    'alpha',
    '--path',
    beta,
    '--json',
  ]);

  const gitCommonDirectory = await realpath(join(beta, '.git'));
  assert.deepEqual(
    { ...result, stderr: parseJson(result.stderr) },
    {
      status: 1,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'repository_not_empty',
        message: `The folder is already repository "beta" (#${betaId}) at ${gitCommonDirectory}, which holds 1 item; move or delete them first.`,
        data: {
          repository: { id: betaId, name: 'beta', gitCommonDirectory },
          itemCount: 1,
          cleanConditionCount: 0,
        },
        next: [
          {
            command: `agent-backlog items list --repository ${betaId}`,
            argv: ['items', 'list', '--repository', String(betaId)],
          },
        ],
      },
    },
  );
  assert.equal(
    (await agentBacklog(root, root, ['repos', '--json'])).stdout,
    before,
  );
});

test('repos relink to a folder that is no Git checkout fails and changes nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');
  await register(root, alpha);
  const plain = join(root, 'plain');
  await mkdir(plain);
  const before = (await agentBacklog(root, root, ['repos', '--json'])).stdout;

  const result = await agentBacklog(root, root, [
    'repos',
    'relink',
    'alpha',
    '--path',
    plain,
    '--json',
  ]);

  assert.deepEqual(
    { ...result, stderr: parseJson(result.stderr) },
    {
      status: 2,
      stdout: '',
      stderr: {
        status: 'error',
        reason: 'invalid_arguments',
        message: `"${plain}" is not a Git checkout.`,
        data: { fields: ['--path'] },
        next: [],
      },
    },
  );
  assert.equal(
    (await agentBacklog(root, root, ['repos', '--json'])).stdout,
    before,
  );
});

test('items create without --repository files the item under the working directory repository', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');

  const added = await agentBacklog(root, beta, [
    'items',
    'create',
    '--title',
    'found in beta',
    '--kind',
    'debt',
    '--work-type',
    'internal',
    '--json',
  ]);

  assert.equal(added.status, 0);
  assert.equal(
    itemResult.parse(JSON.parse(added.stdout)).item.repositoryName,
    'beta',
  );
});

const writes = (stdout: string) =>
  sessionItemsResult.parse(JSON.parse(stdout)).items.map((item) => ({
    id: item.id,
    actions: item.sessionEvents.map((event) => event.action),
  }));

test('add in a Claude Code session records an add event, and items list --session lists the item with it', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');

  const added = await agentBacklog(
    root,
    beta,
    [
      'items',
      'create',
      '--title',
      'found by session A',
      '--kind',
      'debt',
      '--work-type',
      'internal',
      '--json',
    ],
    'session-a',
  );

  assert.equal(added.status, 0);
  const listed = await agentBacklog(
    root,
    beta,
    ['items', 'list', '--session', 'session-a', '--all', '--json'],
    'session-a',
  );
  assert.equal(listed.status, 0);
  const [item] = sessionItemsResult.parse(JSON.parse(listed.stdout)).items;
  assert.equal(item?.title, 'found by session A');
  assert.deepEqual(writes(listed.stdout), [
    {
      id: itemResult.parse(JSON.parse(added.stdout)).item.id,
      actions: ['add'],
    },
  ]);
  assert.equal(typeof item.sessionEvents[0]?.atMs, 'number');
});

test('each write command in a session records its event, in the order they ran', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const run = (args: string[]) => agentBacklog(root, beta, args, 'session-a');
  const { id } = itemResult.parse(
    JSON.parse(
      (
        await run([
          'items',
          'create',
          '--title',
          'worked on by session A',
          '--kind',
          'debt',
          '--work-type',
          'internal',
          '--json',
        ])
      ).stdout,
    ),
  ).item;
  const item = String(id);

  const updated = await run([
    'items',
    'update',
    item,
    '--title',
    'renamed',
    '--json',
  ]);
  const waited = await run([
    'conditions',
    'add',
    item,
    '--event',
    'a third consumer',
    '--json',
  ]);
  const [until] = conditionsResult.parse(JSON.parse(waited.stdout)).conditions;
  assert.ok(until);
  const met = await run([
    'conditions',
    'resolve',
    String(until.id),
    '--message',
    'it came',
    '--json',
  ]);
  const asked = await run([
    'conditions',
    'add',
    item,
    '--question',
    'Now or later?',
    '--json',
  ]);
  const [decision] = conditionsResult.parse(
    JSON.parse(asked.stdout),
  ).conditions;
  assert.ok(decision);
  const decided = await run([
    'conditions',
    'resolve',
    String(decision.id),
    '--message',
    'Now',
    '--json',
  ]);
  const done = await run(['items', 'complete', item, '--json']);
  const reopened = await run(['items', 'reopen', item, '--json']);

  assert.deepEqual(
    [updated, waited, met, asked, decided, done, reopened].map(
      (result) => result.status,
    ),
    [0, 0, 0, 0, 0, 0, 0],
  );
  const listed = await run([
    'items',
    'list',
    '--session',
    'session-a',
    '--json',
  ]);
  assert.deepEqual(writes(listed.stdout), [
    {
      id,
      actions: [
        'add',
        'update',
        'wait',
        'met',
        'ask',
        'decide',
        'done',
        'reopen',
      ],
    },
  ]);
});

test('items delete in a session deletes an item that has events, and items list --session no longer lists it', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const run = (args: string[]) => agentBacklog(root, beta, args, 'session-a');
  const { id: removed } = itemResult.parse(
    JSON.parse(
      (
        await run([
          'items',
          'create',
          '--title',
          'filed by mistake',
          '--kind',
          'debt',
          '--work-type',
          'internal',
          '--json',
        ])
      ).stdout,
    ),
  ).item;
  const { id: kept } = itemResult.parse(
    JSON.parse(
      (
        await run([
          'items',
          'create',
          '--title',
          'still wanted',
          '--kind',
          'debt',
          '--work-type',
          'internal',
          '--json',
        ])
      ).stdout,
    ),
  ).item;

  const result = await run([
    'items',
    'delete',
    String(removed),
    '--yes',
    '--json',
  ]);

  assert.equal(result.status, 0, result.stdout);
  const listed = await run([
    'items',
    'list',
    '--session',
    'session-a',
    '--json',
  ]);
  assert.deepEqual(writes(listed.stdout), [{ id: kept, actions: ['add'] }]);
});

test('writes outside a Claude Code session record no event, and items list --session lists nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');

  const added = await agentBacklog(root, beta, [
    'items',
    'create',
    '--title',
    'filed by a person',
    '--kind',
    'debt',
    '--work-type',
    'internal',
    '--json',
  ]);
  const { id } = itemResult.parse(JSON.parse(added.stdout)).item;
  await agentBacklog(root, beta, [
    'items',
    'update',
    String(id),
    '--title',
    'x',
    '--json',
  ]);
  await agentBacklog(root, beta, ['items', 'complete', String(id), '--json']);

  const listed = await agentBacklog(root, beta, [
    'items',
    'list',
    '--session',
    'session-a',
    '--all',
    '--json',
  ]);
  assert.equal(listed.status, 0);
  assert.deepEqual(itemsResult.parse(JSON.parse(listed.stdout)).items, []);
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
  const { id: shared } = itemResult.parse(
    JSON.parse(
      (
        await agentBacklog(
          root,
          beta,
          [
            'items',
            'create',
            '--title',
            'shared item',
            '--kind',
            'debt',
            '--work-type',
            'internal',
            '--json',
          ],
          'session-a',
        )
      ).stdout,
    ),
  ).item;
  const { id: own } = itemResult.parse(
    JSON.parse(
      (
        await agentBacklog(
          root,
          beta,
          [
            'items',
            'create',
            '--title',
            'only session A',
            '--kind',
            'debt',
            '--work-type',
            'internal',
            '--json',
          ],
          'session-a',
        )
      ).stdout,
    ),
  ).item;

  await agentBacklog(
    root,
    beta,
    ['items', 'complete', String(shared), '--json'],
    'session-b',
  );

  const [writtenByA, writtenByB] = await Array.fromAsync(
    ['session-a', 'session-b'],
    async (session) =>
      writes(
        (
          await agentBacklog(
            root,
            beta,
            ['items', 'list', '--session', session, '--json'],
            session,
          )
        ).stdout,
      ).sort((left, right) => left.id - right.id),
  );
  assert.deepEqual(writtenByA, [
    { id: shared, actions: ['add'] },
    { id: own, actions: ['add'] },
  ]);
  assert.deepEqual(writtenByB, [{ id: shared, actions: ['done'] }]);
});

test('a failed command with --json writes its error as one JSON line on stderr and nothing on stdout', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');

  const shown = await agentBacklog(root, alpha, [
    'items',
    'inspect',
    '424242',
    '--json',
  ]);

  assert.deepEqual(
    {
      ...shown,
      stderr: shown.stderr
        .split('\n')
        .map((line) => (line === '' ? '' : parseJson(line))),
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
          next: [
            { command: 'agent-backlog items list', argv: ['items', 'list'] },
          ],
        },
        '',
      ],
    },
  );
});

test('items create with an unknown kind fails, names the valid kinds and files nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');

  const added = await agentBacklog(root, alpha, [
    'items',
    'create',
    '--title',
    'a bogus kind',
    '--kind',
    'bogus',
    '--work-type',
    'internal',
    '--json',
  ]);

  assert.deepEqual(
    { ...added, stderr: parseJson(added.stderr) },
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
  const items = await agentBacklog(root, alpha, [
    'items',
    'list',
    '--all',
    '--json',
  ]);
  assert.deepEqual(itemsResult.parse(JSON.parse(items.stdout)).items, []);
});

test('items create with an unknown work type fails, names the valid work types and files nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');

  const added = await agentBacklog(root, alpha, [
    'items',
    'create',
    '--title',
    'a bogus work type',
    '--kind',
    'feature',
    '--work-type',
    'bogus',
    '--json',
  ]);

  assert.deepEqual(
    { ...added, stderr: parseJson(added.stderr) },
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
  const items = await agentBacklog(root, alpha, [
    'items',
    'list',
    '--all',
    '--json',
  ]);
  assert.deepEqual(itemsResult.parse(JSON.parse(items.stdout)).items, []);
});

test('items list with an unknown status fails and names the valid statuses', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const alpha = await gitRepository(root, 'alpha');

  const listed = await agentBacklog(root, alpha, [
    'items',
    'list',
    '--status',
    'bogus',
    '--json',
  ]);

  assert.deepEqual(
    { ...listed, stderr: parseJson(listed.stderr) },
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
        name !== 'NODE_COMPILE_CACHE' &&
        name !== 'NODE_DISABLE_COMPILE_CACHE' &&
        name !== 'OPENROUTER_API_KEY',
    ),
  );

  const { exitCode: status, stderr } = await new Command(
    process.execPath,
    ['--no-warnings', CLI, '--help'],
    {
      env: { ...env, HOME: folder.path, TMPDIR: folder.path },
      clock: globalThis,
    },
  ).run();

  assert.deepEqual({ status, stderr }, { status: 0, stderr: '' });
  const cached = await readdir(join(folder.path, 'node-compile-cache'), {
    recursive: true,
  });
  assert.ok(cached.length > 0);
});

test('items reopen opens an item that was completed into another, and a later items complete does not bring the link back', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const [stays = 0, ended = 0] = await Array.fromAsync(
    ['stays', 'filed twice'],
    async (title) =>
      itemResult.parse(
        JSON.parse(
          (
            await agentBacklog(root, beta, [
              'items',
              'create',
              '--title',
              title,
              '--kind',
              'debt',
              '--work-type',
              'internal',
              '--json',
            ])
          ).stdout,
        ),
      ).item.id,
  );
  const into = ['--duplicate-of', String(stays)];
  await agentBacklog(root, beta, ['items', 'complete', String(ended), ...into]);
  const json = [String(ended), '--json'];

  const linked = await agentBacklog(root, beta, ['items', 'inspect', ...json]);
  const reopened = await agentBacklog(root, beta, ['items', 'reopen', ...json]);
  const completed = await agentBacklog(root, beta, [
    'items',
    'complete',
    ...json,
  ]);

  assert.deepEqual(
    itemResult.parse(JSON.parse(linked.stdout)).item['completedInto'],
    { kind: 'duplicate', itemId: stays, itemTitle: 'stays' },
  );
  assert.equal(reopened.status, 0, reopened.stderr);
  assert.equal(completed.status, 0, completed.stderr);
  assert.deepEqual(
    [reopened, completed].map((run) => {
      const { item, outcome } = itemResult.parse(JSON.parse(run.stdout));
      return [outcome, item.status, item['completedInto']];
    }),
    [
      ['reopened', 'open', null],
      ['completed', 'done', null],
    ],
  );
});

async function createItem(
  root: string,
  cwd: string,
  title: string,
  ...options: string[]
): Promise<number> {
  const created = await agentBacklog(root, cwd, [
    'items',
    'create',
    '--title',
    title,
    '--kind',
    'debt',
    '--work-type',
    'internal',
    ...options,
    '--json',
  ]);
  assert.equal(created.status, 0, created.stderr);
  return itemResult.parse(JSON.parse(created.stdout)).item.id;
}

/** The lines of the item's box, without its frame and colors. */
const boxLines = (stdout: string) =>
  stripVTControlCharacters(stdout)
    .split('\n')
    .map((line) => line.replaceAll('│', '').trim());

const inspectNext = (id: number) => ({
  command: `agent-backlog items inspect ${id}`,
  argv: ['items', 'inspect', String(id)],
});

test('items complete with --duplicate-of or --merged-into marks the item done and shows the item it ended in: its kind of link, ID, title and status in the box, and completedInto with --json', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const stays = await createItem(root, beta, 'the original');
  const took = await createItem(root, beta, 'the bigger work');
  const [first, second, third] = await Array.fromAsync(
    ['one', 'two', 'three'],
    (title) => createItem(root, beta, title),
  );
  const complete = (...args: string[]) =>
    agentBacklog(root, beta, ['items', 'complete', ...args]);
  await complete(String(took));

  const duplicate = await complete(
    String(first),
    '--duplicate-of',
    String(stays),
  );
  const merged = await complete(String(second), '--merged-into', String(took));
  const json = await complete(
    String(third),
    '--merged-into',
    `#${took}`,
    '--json',
  );

  assert.deepEqual(
    [duplicate, merged].map(({ status, stdout, stderr }) => {
      const lines = boxLines(stdout);
      const at = lines.indexOf('beta · debt · internal · done');
      return { status, stderr, link: lines[at + 1] };
    }),
    [
      {
        status: 0,
        stderr: '',
        link: `Duplicate of #${stays} the original · open`,
      },
      {
        status: 0,
        stderr: '',
        link: `Merged into #${took} the bigger work · done`,
      },
    ],
  );
  assert.deepEqual([json.status, json.stderr], [0, '']);
  const { item, outcome, next } = itemResult.parse(JSON.parse(json.stdout));
  assert.deepEqual(
    {
      status: item.status,
      completedInto: item['completedInto'],
      outcome,
      next,
    },
    {
      status: 'done',
      completedInto: {
        kind: 'merged',
        itemId: took,
        itemTitle: 'the bigger work',
      },
      outcome: 'completed',
      next: [inspectNext(third ?? 0)],
    },
  );
});

test('items inspect, items update and items delete show the item that an item was completed into in its box, and items list gives it with --json', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const stays = await createItem(root, beta, 'the original');
  const ended = String(await createItem(root, beta, 'filed twice'));
  const run = (...args: string[]) => agentBacklog(root, beta, args);
  await run('items', 'complete', ended, '--duplicate-of', String(stays));

  const listed = await run('items', 'list', '--status', 'done', '--json');
  const boxes = [
    await run('items', 'inspect', ended),
    await run('items', 'update', ended, '--title', 'filed two times'),
    await run('items', 'delete', ended, '--yes'),
  ];

  const link = `Duplicate of #${stays} the original · open`;
  assert.deepEqual(
    boxes.map(({ status, stdout }) => [
      status,
      boxLines(stdout).includes(link),
    ]),
    [
      [0, true],
      [0, true],
      [0, true],
    ],
  );
  assert.deepEqual(
    itemsResult
      .parse(JSON.parse(listed.stdout))
      .items.map((item) => item['completedInto']),
    [{ kind: 'duplicate', itemId: stays, itemTitle: 'the original' }],
  );
});

test('each command that prints an item with --json gives completedInto null for an item that was completed into none', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const run = (...args: string[]) =>
    agentBacklog(root, beta, [...args, '--json'], 'session-a');
  const created = await run(
    ...['items', 'create', '--title', 'done alone'],
    ...['--kind', 'debt', '--work-type', 'internal'],
  );
  const id = String(itemResult.parse(JSON.parse(created.stdout)).item.id);

  const lists = [
    await run('items', 'list'),
    await run('items', 'list', '--session', 'session-a'),
    await run('ready'),
  ];
  const writes = [
    created,
    await run('items', 'inspect', id),
    await run('items', 'update', id, '--title', 'done all alone'),
    await run('conditions', 'add', id, '--event', 'a third consumer'),
    await run('items', 'complete', id),
    await run('items', 'complete', id),
    await run('items', 'reopen', id),
    await run('items', 'delete', id, '--dry-run'),
    await run('items', 'delete', id, '--yes'),
  ];

  assert.deepEqual(
    lists.map(({ stdout }) =>
      itemsResult
        .parse(JSON.parse(stdout))
        .items.map((item) => item['completedInto']),
    ),
    lists.map(() => [null]),
  );
  assert.deepEqual(
    writes.map(
      ({ stdout }) =>
        itemResult.parse(JSON.parse(stdout)).item['completedInto'],
    ),
    writes.map(() => null),
  );
});

test('items complete with an option on a done item writes or replaces its link, keeps the completion time and records an update; the same link again, or no option, is unchanged', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const stays = String(await createItem(root, beta, 'the original'));
  const took = String(await createItem(root, beta, 'the bigger work'));
  const ended = String(await createItem(root, beta, 'filed twice'));
  const complete = async (...options: string[]) => {
    const { stdout } = await agentBacklog(
      root,
      beta,
      ['items', 'complete', ended, ...options, '--json'],
      'session-a',
    );
    const { item, outcome } = itemResult.parse(JSON.parse(stdout));
    return { item, outcome };
  };

  const done = await complete();
  const written = await complete('--duplicate-of', stays);
  const again = await complete('--duplicate-of', stays);
  const otherKind = await complete('--merged-into', stays);
  const otherItem = await complete('--merged-into', took);
  const plain = await complete();

  const runs = [done, written, again, otherKind, otherItem, plain];
  const original = { itemId: Number(stays), itemTitle: 'the original' };
  const bigger = { itemId: Number(took), itemTitle: 'the bigger work' };
  assert.deepEqual(
    runs.map(({ item, outcome }) => [outcome, item['completedInto']]),
    [
      ['completed', null],
      ['completed', { kind: 'duplicate', ...original }],
      ['unchanged', { kind: 'duplicate', ...original }],
      ['completed', { kind: 'merged', ...original }],
      ['completed', { kind: 'merged', ...bigger }],
      ['unchanged', { kind: 'merged', ...bigger }],
    ],
  );
  assert.equal(typeof done.item['completedAtMs'], 'number');
  assert.deepEqual(
    new Set(runs.map(({ item }) => item['completedAtMs'])),
    new Set([done.item['completedAtMs']]),
  );
  const listed = await agentBacklog(root, beta, [
    'items',
    'list',
    '--session',
    'session-a',
    '--json',
  ]);
  assert.deepEqual(writes(listed.stdout), [
    { id: Number(ended), actions: ['done', 'update', 'update', 'update'] },
  ]);
});

test('items complete with an option that replaces a link says which link it replaced: a line under the new link in the box, and replacedLink with --json; the same link again and a first link replace none, and a call without an option has no such field', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const stays = await createItem(root, beta, 'the original');
  const took = await createItem(root, beta, 'the bigger work');
  const [shown, printed] = await Array.fromAsync(
    ['shown', 'printed'],
    async (title) => String(await createItem(root, beta, title)),
  );
  const complete = async (id: string | undefined, ...options: string[]) =>
    (
      await agentBacklog(root, beta, [
        'items',
        'complete',
        id ?? '',
        ...options,
      ])
    ).stdout;
  const duplicate = ['--duplicate-of', String(stays)];
  const merged = ['--merged-into', String(took)];

  const boxes = [
    await complete(shown, ...duplicate),
    await complete(shown, ...merged),
    await complete(shown, ...merged),
    await complete(shown, ...duplicate),
  ];
  const documents = [
    await complete(printed, '--json'),
    await complete(printed, ...duplicate, '--json'),
    await complete(printed, ...merged, '--json'),
    await complete(printed, ...merged, '--json'),
    await complete(printed, ...duplicate, '--json'),
    await complete(printed, '--json'),
  ];

  const duplicateLine = `Duplicate of #${stays} the original`;
  const mergedLine = `Merged into #${took} the bigger work`;
  assert.deepEqual(
    boxes.map((box) => {
      const lines = boxLines(box);
      const status = lines.indexOf('beta · debt · internal · done');
      const updated = lines.findIndex((line) => line.startsWith('Updated '));
      return lines.slice(status + 1, updated);
    }),
    [
      [`${duplicateLine} · open`],
      [`${mergedLine} · open`, `Replaced: ${duplicateLine}`],
      [`${mergedLine} · open`],
      [`${duplicateLine} · open`, `Replaced: ${mergedLine}`],
    ],
  );
  const original = {
    kind: 'duplicate',
    itemId: stays,
    itemTitle: 'the original',
  };
  const bigger = { kind: 'merged', itemId: took, itemTitle: 'the bigger work' };
  assert.deepEqual(
    documents.map((document) => {
      const { item, outcome } = itemResult.parse(JSON.parse(document));
      const { completedInto, replacedLink } = item;
      return { outcome, completedInto, replacedLink };
    }),
    [
      { outcome: 'completed', completedInto: null, replacedLink: undefined },
      { outcome: 'completed', completedInto: original, replacedLink: null },
      { outcome: 'completed', completedInto: bigger, replacedLink: original },
      { outcome: 'unchanged', completedInto: bigger, replacedLink: null },
      { outcome: 'completed', completedInto: original, replacedLink: bigger },
      {
        outcome: 'unchanged',
        completedInto: original,
        replacedLink: undefined,
      },
    ],
  );
});

test('items complete without an option completes an item whose description names the item it ended in, and gives the two commands that record the link; one of them records it', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  const beta = await gitRepository(root, 'beta');
  const stays = await createItem(root, beta, 'the original');
  const note = [
    '--description',
    `The queue stops.\n\nCLOSED 2026-12-18 as a duplicate of #${stays} (same cause).`,
  ];
  const plain = await createItem(root, beta, 'filed twice', ...note);
  const machine = await createItem(root, beta, 'filed a third time', ...note);
  const linkCommand = (id: number, option: string, when: string) => {
    const argv = ['items', 'complete', String(id), option, String(stays)];
    return { command: `agent-backlog ${argv.join(' ')}`, argv, when };
  };

  const completed = await agentBacklog(root, beta, [
    'items',
    'complete',
    String(plain),
  ]);
  const again = await agentBacklog(root, beta, [
    'items',
    'complete',
    String(plain),
  ]);
  const json = await agentBacklog(root, beta, [
    'items',
    'complete',
    String(machine),
    '--json',
  ]);
  const { item, next } = itemResult.parse(JSON.parse(json.stdout));
  const followed = await agentBacklog(root, beta, [
    ...linkCommand(machine, '--duplicate-of', '').argv,
    '--json',
  ]);

  assert.equal(completed.status, 0);
  assert.equal(
    completed.stderr,
    [
      `The description of #${plain} names #${stays} as the item it ended in, but no link records it.`,
      `Next: agent-backlog items complete ${plain} --duplicate-of ${stays}`,
      `Next: agent-backlog items complete ${plain} --merged-into ${stays}`,
      '',
    ].join('\n'),
  );
  assert.ok(
    boxLines(completed.stdout).includes('beta · debt · internal · done'),
  );
  assert.deepEqual([again.status, again.stderr], [0, '']);
  assert.deepEqual(
    [json.status, json.stderr, item.status, item['completedInto'], next],
    [
      0,
      '',
      'done',
      null,
      [
        linkCommand(
          machine,
          '--duplicate-of',
          `#${machine} was filed for the same problem or change as #${stays}`,
        ),
        linkCommand(
          machine,
          '--merged-into',
          `#${machine} was a different request, and #${stays} took over its work`,
        ),
        inspectNext(machine),
      ],
    ],
  );
  assert.deepEqual(
    itemResult.parse(JSON.parse(followed.stdout)).item['completedInto'],
    { kind: 'duplicate', itemId: stays, itemTitle: 'the original' },
  );
});

test('the database refuses a link on an open item, the reopen of an item that has a link, and a drop of the items while a link is left', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-cli-',
  );
  const root = folder.path;
  // The other item is the newer one: a drop deletes the older row first, and
  // only the foreign key of that row's own link can refuse it then.
  const [ended, stays, unfinished] = [1, 2, 3];
  {
    const store = new BacklogRepository(join(root, '.agent-backlog'));
    try {
      for (const title of ['ended', 'stays', 'unfinished']) {
        store.create(
          { name: 'beta', gitCommonDirectory: '/beta/.git' },
          { title, kind: 'debt', workType: 'internal' },
        );
      }
      store.complete(ended, { kind: 'merged', itemId: stays });
    } finally {
      store.close();
    }
  }

  // No command makes these writes, so the test makes them on the file.
  using database = open(databaseFile(root));
  const refused = /FOREIGN KEY constraint failed/;
  assert.throws(() => {
    database.exec(
      `INSERT INTO completed_into (item_id, kind, into_item_id)
       VALUES (${unfinished}, 'merged', ${stays})`,
    );
  }, refused);
  assert.throws(() => {
    database.exec(
      `UPDATE backlog_items SET completed_at_ms = NULL WHERE id = ${ended}`,
    );
  }, refused);
  // A filed row refuses the drop too, and an item of schema 9 has none.
  database.exec('DELETE FROM filed_items');
  assert.throws(() => {
    database.exec('DROP TABLE backlog_items');
  }, refused);
  assert.deepEqual(
    database
      .prepare('SELECT item_id, kind, into_item_id FROM completed_into')
      .all()
      .map((row) => ({ ...row })),
    [{ item_id: ended, kind: 'merged', into_item_id: stays }],
  );
});
