// How many requests each hot command sends to the server of
// AGENT_BACKLOG_URL: one when no npm or Git check is stale, and one more,
// which saves the checks the CLI ran, when one is (#7364). A proxy between
// the CLI and `agent-backlog serve` counts the requests.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import {
  IncomingMessage,
  type ServerResponse,
  request as httpRequest,
} from 'node:http';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { TemporaryFiles } from '@zukhruf/fs';
import { TcpEndpoint } from '@zukhruf/net';
import { HttpServer } from '@zukhruf/net/http';

import {
  conditionsResult,
  inspectedItemResult,
  itemResult,
  itemsResult,
  parseJson,
} from '../testing/cli-results.ts';
import { startServer } from '../testing/started-server.ts';

const CLI = fileURLToPath(new URL('../cli.ts', import.meta.url));

/** Sends the request on to the server at `origin`, and its answer back. */
async function forward(
  origin: string,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const upstream = httpRequest(new URL(request.url ?? '/', origin), {
    method: request.method,
    headers: request.headers,
    agent: false,
  });
  const answered: Promise<unknown[]> = once(upstream, 'response');
  await pipeline(request, upstream);
  const [answer] = await answered;
  assert.ok(answer instanceof IncomingMessage);
  response.writeHead(answer.statusCode ?? 502, answer.headers);
  await pipeline(answer, response);
}

/**
 * `agent-backlog serve` over a database in a temporary folder, behind a proxy
 * that records each request, and a Git checkout; `run` runs the CLI in that
 * checkout through the proxy and answers the paths it posted.
 */
async function servedCheckout() {
  await using stack = new AsyncDisposableStack();
  const folder = stack.use(
    await new TemporaryFiles().directory('agent-backlog-round-trips-'),
  );
  const checkoutPath = join(folder.path, 'checkout');
  await mkdir(checkoutPath);
  const env = {
    ...process.env,
    HOME: folder.path,
    AGENT_BACKLOG_URL: undefined,
    OPENROUTER_API_KEY: undefined,
  };
  execFileSync('git', ['init', '--quiet'], { cwd: checkoutPath, env });
  const server = await startServer(env);
  stack.use(server.process);
  const posts: string[] = [];
  const proxy = stack.use(
    await new HttpServer(async (request, response) => {
      posts.push(request.url ?? '');
      await forward(server.origin, request, response);
    }).serve(new TcpEndpoint()),
  );
  const agentBacklog = async (args: readonly string[], url: string) => {
    const { promise, resolve } = Promise.withResolvers<{
      stdout: string;
      stderr: string;
    }>();
    const child = execFile(
      process.execPath,
      ['--no-warnings', CLI, ...args, '--json'],
      {
        cwd: checkoutPath,
        env: { ...env, AGENT_BACKLOG_URL: url },
        encoding: 'utf8',
      },
      (_error, stdout, stderr) => {
        resolve({ stdout, stderr });
      },
    );
    const output = await promise;
    return { ...output, status: child.exitCode };
  };
  const run = async (args: readonly string[]) => {
    const sent = posts.length;
    const { status, stdout, stderr } = await agentBacklog(args, proxy.origin);
    assert.equal(status, 0, stderr);
    return { posts: posts.slice(sent), json: () => parseJson(stdout) };
  };
  const moved = stack.move();
  return {
    origin: server.origin,
    agentBacklog,
    run,
    [Symbol.asyncDispose]: () => moved.disposeAsync(),
  };
}

/**
 * An open item of the checkout held by a clean condition never checked: the
 * connection breaks when the command that adds the condition saves its check.
 */
async function itemWithUncheckedClean(
  served: Awaited<ReturnType<typeof servedCheckout>>,
): Promise<{ id: number }> {
  const created = await served.run([
    'items',
    'create',
    '--title',
    'Ship the parser',
    '--kind',
    'feature',
    '--work-type',
    'internal',
  ]);
  const { item } = itemResult.parse(created.json());
  const lost: string[] = [];
  await using losing = await new HttpServer(async (request, response) => {
    if (request.url === '/backlog/views/saveChecks') {
      lost.push(request.url);
      response.destroy();
      return;
    }
    await forward(served.origin, request, response);
  }).serve(new TcpEndpoint());
  const added = await served.agentBacklog(
    [
      'conditions',
      'add',
      String(item.id),
      '--clean',
      `${item.repositoryName}:src/**`,
    ],
    losing.origin,
  );
  assert.deepEqual(lost, ['/backlog/views/saveChecks'], added.stderr);
  return item;
}

test('items inspect sends one request, and one more that saves a stale check it ran', async () => {
  await using served = await servedCheckout();
  const item = await itemWithUncheckedClean(served);

  const stale = await served.run(['items', 'inspect', String(item.id)]);
  const warm = await served.run(['items', 'inspect', String(item.id)]);

  assert.deepEqual(stale.posts, [
    '/backlog/views/item',
    '/backlog/views/saveChecks',
  ]);
  assert.equal(inspectedItemResult.parse(stale.json()).item.readiness, 'ready');
  assert.deepEqual(warm.posts, ['/backlog/views/item']);
});

test('items list sends one request, and one more that saves a stale check it ran', async () => {
  await using served = await servedCheckout();
  await itemWithUncheckedClean(served);

  const stale = await served.run(['items', 'list']);
  const warm = await served.run(['items', 'list']);
  const ids = await served.run(['items', 'list', '--item', '1']);
  const words = await served.run(['items', 'list', '-q', 'parser']);

  assert.deepEqual(stale.posts, [
    '/backlog/views/snapshot',
    '/backlog/views/saveChecks',
  ]);
  assert.deepEqual(
    itemsResult.parse(stale.json()).items.map((listed) => listed.readiness),
    ['ready'],
  );
  assert.deepEqual(warm.posts, ['/backlog/views/snapshot']);
  assert.deepEqual(ids.posts, ['/backlog/views/snapshot']);
  assert.deepEqual(words.posts, ['/backlog/views/snapshot']);
});

test('conditions list sends one request, and one more that saves a stale check it ran', async () => {
  await using served = await servedCheckout();
  await itemWithUncheckedClean(served);

  const stale = await served.run(['conditions', 'list']);
  const warm = await served.run(['conditions', 'list']);

  assert.deepEqual(stale.posts, [
    '/backlog/views/snapshot',
    '/backlog/views/saveChecks',
  ]);
  assert.deepEqual(
    conditionsResult
      .parse(stale.json())
      .conditions.map((condition) => condition.state),
    ['met'],
  );
  assert.deepEqual(warm.posts, ['/backlog/views/snapshot']);
});

test('ready sends one request, and a second with the stale check it ran', async () => {
  await using served = await servedCheckout();
  const item = await itemWithUncheckedClean(served);

  const stale = await served.run(['ready']);
  const warm = await served.run(['ready']);
  const listed = await served.run(['items', 'list', '--item', String(item.id)]);

  assert.deepEqual(stale.posts, [
    '/backlog/views/ready',
    '/backlog/views/ready',
  ]);
  assert.deepEqual(itemsResult.parse(stale.json()).items, [
    {
      ...itemsResult.parse(listed.json()).items[0],
      readiness: 'ready',
      newlyReady: true,
    },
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
    `${itemResult.parse(warm.json()).item.repositoryName}:src/**`,
  ]);

  assert.deepEqual(warm.posts, ['/backlog/views/create']);
  assert.equal(
    inspectedItemResult.parse(warm.json()).item.readiness,
    'waiting',
  );
  assert.deepEqual(stale.posts, [
    '/backlog/views/create',
    '/backlog/views/saveChecks',
  ]);
  assert.equal(inspectedItemResult.parse(stale.json()).item.readiness, 'ready');
});

test('conditions add sends one request, and one more that saves the check of an added clean condition', async () => {
  await using served = await servedCheckout();
  const created = await served.run([
    'items',
    'create',
    '--title',
    'Ship the parser',
    '--kind',
    'feature',
    '--work-type',
    'internal',
  ]);
  const { item } = itemResult.parse(created.json());
  const add = ['conditions', 'add', String(item.id)];

  const warm = await served.run([...add, '--event', 'a third consumer']);
  const stale = await served.run([
    ...add,
    '--clean',
    `${item.repositoryName}:src/**`,
  ]);

  assert.deepEqual(warm.posts, ['/backlog/views/addConditions']);
  assert.deepEqual(
    conditionsResult
      .parse(warm.json())
      .conditions.map((condition) => condition.kind),
    ['until'],
  );
  assert.deepEqual(stale.posts, [
    '/backlog/views/addConditions',
    '/backlog/views/saveChecks',
  ]);
  assert.deepEqual(
    conditionsResult
      .parse(stale.json())
      .conditions.map((condition) => [condition.kind, condition.state]),
    [['clean', 'met']],
  );
});
