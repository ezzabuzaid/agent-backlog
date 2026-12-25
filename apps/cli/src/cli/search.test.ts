import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { Command } from '@zukhruf/process';
import z from 'zod';

import {
  errorResult,
  itemResult,
  itemsResult,
} from '../testing/cli-results.ts';
import { cliUnderTest } from '../testing/tested-cli.ts';

const CLI = cliUnderTest(import.meta.url);

// HOME points the CLI at a backlog in the test's own folder. The CLI gets no
// OPENROUTER_API_KEY of the machine, so no test makes a paid call.
async function agentBacklog(
  home: string,
  cwd: string,
  args: string[],
  openRouterKey?: '',
) {
  const {
    exitCode: status,
    stdout,
    stderr,
  } = await new Command(process.execPath, ['--no-warnings', CLI, ...args], {
    cwd,
    env: {
      ...process.env,
      HOME: home,
      AGENT_BACKLOG_URL: undefined,
      OPENROUTER_API_KEY: openRouterKey,
    },
    clock: globalThis,
  }).run();
  return { status, stdout, stderr };
}

async function gitRepository(root: string, name: string) {
  const directory = join(root, name);
  await mkdir(directory);
  execFileSync('git', ['init', '--quiet'], { cwd: directory });
  return directory;
}

async function add(home: string, cwd: string, title: string) {
  const added = await agentBacklog(home, cwd, [
    'items',
    'create',
    '--title',
    title,
    '--kind',
    'defect',
    '--work-type',
    'unplanned',
    '--json',
  ]);
  assert.equal(added.status, 0, added.stdout);
  return itemResult.parse(JSON.parse(added.stdout)).item.id;
}

test('items list --query lists the items of the search index with their filters', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const beta = await gitRepository(home, 'beta');
  const inAlpha = await add(
    home,
    alpha,
    '@nx/dependency-checks errors in alpha',
  );
  const inBeta = await add(home, beta, '@nx/dependency-checks errors in beta');
  await add(home, alpha, 'flaky reaper on CI');

  const everywhere = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--all',
    '--query',
    'dependency-checks',
    '--json',
  ]);
  const inRepository = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--repository',
    'beta',
    '--query',
    'dependency-checks',
    '--json',
  ]);

  assert.equal(everywhere.status, 0, everywhere.stdout);
  assert.deepEqual(
    itemsResult
      .parse(JSON.parse(everywhere.stdout))
      .items.map((item) => item.id)
      .sort((left, right) => left - right),
    [inAlpha, inBeta].sort((left, right) => left - right),
  );
  assert.deepEqual(
    itemsResult
      .parse(JSON.parse(inRepository.stdout))
      .items.map((item) => item.id),
    [inBeta],
  );
});

test('items list --similar with no key, or an empty one, exits 2 and names OPENROUTER_API_KEY, and --query still finds the item', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const item = await add(home, alpha, 'session ends after token expiry');

  const keys = [undefined, ''] as const;
  const similar = await Array.fromAsync(keys, async (key) => {
    const refused = await agentBacklog(
      home,
      alpha,
      [
        'items',
        'list',
        '--all',
        '--similar',
        'user is signed out unexpectedly',
        '--json',
      ],
      key,
    );
    return {
      ...refused,
      stderr: errorResult.parse(JSON.parse(refused.stderr)),
    };
  });
  const byWords = await Array.fromAsync(keys, async (key) => {
    const { stdout } = await agentBacklog(
      home,
      alpha,
      ['items', 'list', '--query', 'token', '--json'],
      key,
    );
    return itemsResult.parse(JSON.parse(stdout)).items.map(({ id }) => id);
  });

  const refused = {
    status: 2,
    stdout: '',
    stderr: {
      status: 'action_required',
      reason: 'openrouter_key_required',
      message:
        '--similar needs OPENROUTER_API_KEY: the OpenRouter key that embeds the items and the text with perplexity/pplx-embed-v1-0.6b. With AGENT_BACKLOG_URL set, the server there needs it.',
      data: { variable: 'OPENROUTER_API_KEY' },
      next: [],
    },
  };
  assert.deepEqual(similar, [refused, refused]);
  assert.deepEqual(byWords, [[item], [item]]);
});

test('items list refuses --query with --similar and --limit below 1, and -n alone limits the list', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');

  const both = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--query',
    'docker',
    '--similar',
    'docker',
  ]);
  await add(home, alpha, 'first of two');
  await add(home, alpha, 'second of two');
  const limitAlone = await agentBacklog(home, alpha, [
    'items',
    'list',
    '-n',
    '1',
    '--json',
  ]);
  const zero = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--similar',
    'docker',
    '--limit',
    '0',
  ]);

  assert.equal(both.status, 2);
  assert.match(both.stderr, /Use either --query or --similar, not both\./);
  assert.equal(limitAlone.status, 0, limitAlone.stderr);
  assert.equal(
    itemsResult.parse(JSON.parse(limitAlone.stdout)).items.length,
    1,
  );
  assert.equal(zero.status, 2);
  assert.match(zero.stderr, /--limit takes a positive whole number; got "0"\./);
});

test('items list --query lists the best match first', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const medium = await add(
    home,
    alpha,
    'docker build fails on the arm64 runner',
  );
  const best = await add(home, alpha, 'docker docker');
  const worst = await add(
    home,
    alpha,
    'docker build fails on the arm64 runner after the upgrade of the base image',
  );

  const found = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--query',
    'docker',
    '--json',
  ]);

  assert.deepEqual(
    itemsResult.parse(JSON.parse(found.stdout)).items.map((item) => item.id),
    [best, medium, worst],
  );
});

test('items list --item lists the items of the ids in any repository and status, as items list --json prints them, and leaves out ids that do not exist', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const beta = await gitRepository(home, 'beta');
  const inAlpha = await add(home, alpha, 'flaky reaper on CI');
  const inBeta = await add(home, beta, 'docker build fails on arm64');
  const unasked = await add(home, alpha, 'slow typecheck');
  const done = await agentBacklog(home, beta, [
    'items',
    'complete',
    String(inBeta),
    '--json',
  ]);
  assert.equal(done.status, 0, done.stderr);

  const listed = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--item',
    `${inAlpha},${inBeta},99999`,
    '--json',
  ]);
  const everything = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--all',
    '--json',
  ]);

  assert.equal(listed.status, 0, listed.stderr);
  const { items } = itemsResult.parse(JSON.parse(listed.stdout));
  assert.deepEqual(
    items.map((item) => item.id).sort((left, right) => left - right),
    [inAlpha, inBeta].sort((left, right) => left - right),
  );
  assert.deepEqual(
    items.toSorted((left, right) => left.id - right.id),
    itemsResult
      .parse(JSON.parse(everything.stdout))
      .items.filter((item) => item.id !== unasked)
      .toSorted((left, right) => left.id - right.id),
  );
});

test('items list --item with an existing and a missing ID exits 0 and lists only the existing item, as a consumer that reads a missing ID as not found expects', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const existing = await add(home, alpha, 'an item that exists');

  const listed = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--item',
    `${existing},99999`,
    '--json',
  ]);

  const result = itemsResult.parse(JSON.parse(listed.stdout));
  assert.deepEqual(
    {
      status: listed.status,
      stderr: listed.stderr,
      keys: Object.keys(z.looseObject({}).parse(JSON.parse(listed.stdout))),
      ids: result.items.map((item) => item.id),
      pagination: result.pagination,
    },
    {
      status: 0,
      stderr: '',
      keys: ['items', 'pagination'],
      ids: [existing],
      pagination: { next: null },
    },
  );
});

test('items list --item keeps only the ids within --repository and --status', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  const beta = await gitRepository(home, 'beta');
  const openInAlpha = await add(home, alpha, 'flaky reaper on CI');
  const doneInAlpha = await add(home, alpha, 'slow typecheck');
  const openInBeta = await add(home, beta, 'docker build fails on arm64');
  const done = await agentBacklog(home, alpha, [
    'items',
    'complete',
    String(doneInAlpha),
    '--json',
  ]);
  assert.equal(done.status, 0, done.stderr);
  const ids = `${openInAlpha},${doneInAlpha},${openInBeta}`;

  const inBeta = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--item',
    ids,
    '--repository',
    'beta',
    '--json',
  ]);
  const open = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--item',
    ids,
    '--status',
    'open',
    '--json',
  ]);

  assert.deepEqual(
    itemsResult.parse(JSON.parse(inBeta.stdout)).items.map((item) => item.id),
    [openInBeta],
  );
  assert.deepEqual(
    itemsResult
      .parse(JSON.parse(open.stdout))
      .items.map((item) => item.id)
      .sort((left, right) => left - right),
    [openInAlpha, openInBeta].sort((left, right) => left - right),
  );
});

test('items list --item with an id that is no positive whole number, a search or --session fails with one invalid_arguments line on stderr', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-search-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');

  const notAnId = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--item',
    '12,#13',
    '--json',
  ]);
  const zero = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--item',
    '0',
    '--json',
  ]);
  const withSearch = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--item',
    '12',
    '--query',
    'docker',
    '--json',
  ]);
  const withSession = await agentBacklog(home, alpha, [
    'items',
    'list',
    '--item',
    '12',
    '--session',
    'a-session',
    '--json',
  ]);

  assert.deepEqual(
    [notAnId, zero, withSearch, withSession],
    [
      [
        '--item takes positive item IDs separated by commas; got "12,#13".',
        ['--item'],
      ],
      [
        '--item takes positive item IDs separated by commas; got "0".',
        ['--item'],
      ],
      ['Use either --item or a search, not both.', ['--item', '--query']],
      ['Use either --session or --item, not both.', ['--session', '--item']],
    ].map(([message, fields]) => ({
      status: 2,
      stdout: '',
      stderr: `${JSON.stringify({
        status: 'error',
        reason: 'invalid_arguments',
        message,
        data: { fields },
        next: [],
      })}\n`,
    })),
  );
});

test('items list --json exits quietly with 141 when its reader closes the pipe early', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-epipe-',
  );
  const home = folder.path;
  const alpha = await gitRepository(home, 'alpha');
  await add(home, alpha, 'a pipe reader that stops early');

  const child = spawn(
    process.execPath,
    ['--no-warnings', CLI, 'items', 'list', '--all', '--json'],
    {
      cwd: alpha,
      env: {
        ...process.env,
        HOME: home,
        AGENT_BACKLOG_URL: undefined,
        OPENROUTER_API_KEY: undefined,
      },
    },
  );
  child.stdout.destroy();
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const closed: unknown[] = await once(child, 'close');

  assert.equal(closed[0], 141);
  assert.equal(stderr, '');
});
