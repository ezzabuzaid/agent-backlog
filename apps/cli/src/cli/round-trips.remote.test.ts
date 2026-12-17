// How many requests each hot command sends to the server of
// AGENT_BACKLOG_URL: one when no npm or Git check is stale, and one more,
// which saves the checks the CLI ran, when one is (#7364). The test serves
// its own store as `agent-backlog serve` does, and counts the requests there.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { TemporaryFiles } from '@zukhruf/fs';
import { TcpEndpoint } from '@zukhruf/net';
import { HttpServer } from '@zukhruf/net/http';

import { serveBacklog } from '@agent-backlog/backlog-remote';
import { BacklogRepository } from '@agent-backlog/backlog-store';
import { resolveCurrentGitRepository } from '@agent-backlog/git-repository';
import { StoredViews } from '@agent-backlog/readiness';

import { LocalSearch } from './local-search.ts';

const CLI = fileURLToPath(new URL('../cli.ts', import.meta.url));

/**
 * A store in a temporary folder, served on a free port of 127.0.0.1, with a
 * registered Git checkout whose items each command reads; `run` runs the CLI
 * in that checkout against the server and answers the paths it posted.
 */
async function servedCheckout() {
  const stack = new AsyncDisposableStack();
  try {
    const folder = stack.use(
      await new TemporaryFiles().directory('agent-backlog-round-trips-'),
    );
    const checkoutPath = join(folder.path, 'checkout');
    await mkdir(checkoutPath);
    execFileSync('git', ['init', '--quiet'], {
      cwd: checkoutPath,
      env: { ...process.env, HOME: folder.path },
    });
    const store = new BacklogRepository(join(folder.path, 'backlog'));
    stack.defer(() => store.close());
    const search = new LocalSearch(join(folder.path, 'backlog'), store);
    const listener = serveBacklog(
      store,
      search,
      new StoredViews(store, search),
    );
    const posts: string[] = [];
    const serving = stack.use(
      await new HttpServer((request, response) => {
        posts.push(request.url ?? '');
        return listener(request, response);
      }).serve(new TcpEndpoint()),
    );
    const repository = store.registerRepository(
      resolveCurrentGitRepository(checkoutPath),
    );
    const run = async (args: readonly string[]) => {
      const sent = posts.length;
      const { promise, resolve } = Promise.withResolvers<{
        stdout: string;
        stderr: string;
      }>();
      const child = execFile(
        process.execPath,
        ['--no-warnings', CLI, ...args, '--json'],
        {
          cwd: checkoutPath,
          env: {
            ...process.env,
            HOME: folder.path,
            AGENT_BACKLOG_URL: serving.origin,
          },
          encoding: 'utf8',
        },
        (_error, stdout, stderr) => {
          resolve({ stdout, stderr });
        },
      );
      const { stdout, stderr } = await promise;
      assert.equal(child.exitCode, 0, stderr);
      return { posts: posts.slice(sent), json: () => JSON.parse(stdout) };
    };
    const moved = stack.move();
    return {
      store,
      repository,
      run,
      [Symbol.asyncDispose]: () => moved.disposeAsync(),
    };
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}

/** An open item of the checkout held by a clean condition never checked. */
function itemWithUncheckedClean(
  served: Awaited<ReturnType<typeof servedCheckout>>,
) {
  return served.store.create(
    served.repository,
    { title: 'Ship the parser', kind: 'feature', workType: 'internal' },
    [{ kind: 'clean', repositoryId: served.repository.id, glob: 'src/**' }],
  );
}

test('items inspect sends one request, and one more that saves a stale check it ran', async () => {
  await using served = await servedCheckout();
  const item = itemWithUncheckedClean(served);

  const stale = await served.run(['items', 'inspect', String(item.id)]);
  const warm = await served.run(['items', 'inspect', String(item.id)]);

  assert.deepEqual(stale.posts, [
    '/backlog/views/item',
    '/backlog/views/saveChecks',
  ]);
  assert.equal(stale.json().item.readiness, 'ready');
  assert.deepEqual(warm.posts, ['/backlog/views/item']);
});

test('items list sends one request, and one more that saves a stale check it ran', async () => {
  await using served = await servedCheckout();
  itemWithUncheckedClean(served);

  const stale = await served.run(['items', 'list']);
  const warm = await served.run(['items', 'list']);
  const ids = await served.run(['items', 'list', '--item', '1']);
  const words = await served.run(['items', 'list', '-q', 'parser']);

  assert.deepEqual(stale.posts, [
    '/backlog/views/snapshot',
    '/backlog/views/saveChecks',
  ]);
  assert.deepEqual(
    stale.json().items.map((listed: { readiness: string }) => listed.readiness),
    ['ready'],
  );
  assert.deepEqual(warm.posts, ['/backlog/views/snapshot']);
  assert.deepEqual(ids.posts, ['/backlog/views/snapshot']);
  assert.deepEqual(words.posts, ['/backlog/views/snapshot']);
});

test('conditions list sends one request, and one more that saves a stale check it ran', async () => {
  await using served = await servedCheckout();
  itemWithUncheckedClean(served);

  const stale = await served.run(['conditions', 'list']);
  const warm = await served.run(['conditions', 'list']);

  assert.deepEqual(stale.posts, [
    '/backlog/views/snapshot',
    '/backlog/views/saveChecks',
  ]);
  assert.deepEqual(
    stale
      .json()
      .conditions.map((condition: { state: string }) => condition.state),
    ['met'],
  );
  assert.deepEqual(warm.posts, ['/backlog/views/snapshot']);
});

test('ready sends one request, and a second with the stale check it ran', async () => {
  await using served = await servedCheckout();
  const item = itemWithUncheckedClean(served);

  const stale = await served.run(['ready']);
  const warm = await served.run(['ready']);

  assert.deepEqual(stale.posts, [
    '/backlog/views/ready',
    '/backlog/views/ready',
  ]);
  assert.deepEqual(stale.json().items, [
    { ...served.store.get(item.id), readiness: 'ready', newlyReady: true },
  ]);
  assert.deepEqual(warm.posts, ['/backlog/views/ready']);
});

test('items create sends one request, and one more that saves the check of a new clean condition', async () => {
  await using served = await servedCheckout();
  const create = ['items', 'create', '--kind', 'feature', '--work-type'];

  const warm = await served.run([
    ...create,
    'internal',
    '--title',
    'Ship the parser',
    '--event',
    'a third consumer',
  ]);
  const stale = await served.run([
    ...create,
    'internal',
    '--title',
    'Ship the lexer',
    '--clean',
    `${served.repository.name}:src/**`,
  ]);

  assert.deepEqual(warm.posts, ['/backlog/views/create']);
  assert.equal(warm.json().item.readiness, 'waiting');
  assert.deepEqual(stale.posts, [
    '/backlog/views/create',
    '/backlog/views/saveChecks',
  ]);
  assert.equal(stale.json().item.readiness, 'ready');
});

test('conditions add sends one request, and one more that saves the check of an added clean condition', async () => {
  await using served = await servedCheckout();
  const item = served.store.create(served.repository, {
    title: 'Ship the parser',
    kind: 'feature',
    workType: 'internal',
  });
  const add = ['conditions', 'add', String(item.id)];

  const warm = await served.run([...add, '--event', 'a third consumer']);
  const stale = await served.run([
    ...add,
    '--clean',
    `${served.repository.name}:src/**`,
  ]);

  assert.deepEqual(warm.posts, ['/backlog/views/addConditions']);
  assert.deepEqual(
    warm.json().conditions.map((condition: { kind: string }) => condition.kind),
    ['until'],
  );
  assert.deepEqual(stale.posts, [
    '/backlog/views/addConditions',
    '/backlog/views/saveChecks',
  ]);
  assert.deepEqual(
    stale
      .json()
      .conditions.map((condition: { kind: string; state: string }) => [
        condition.kind,
        condition.state,
      ]),
    [['clean', 'met']],
  );
});
