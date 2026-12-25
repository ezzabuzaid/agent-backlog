import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { test } from 'node:test';

import { open } from '@zukhruf/sqlite-open';
import z from 'zod';

import { itemsResult } from '../testing/cli-results.ts';
import { TestedCli } from '../testing/tested-cli.ts';

const CLI = new TestedCli(import.meta.url);

test('items list --query lists the items of the search index with their filters', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const beta = await home.gitRepository('beta');
  const { id: inAlpha } = await home.filedItem(
    alpha,
    '@nx/dependency-checks errors in alpha',
  );
  const { id: inBeta } = await home.filedItem(
    beta,
    '@nx/dependency-checks errors in beta',
  );
  await home.filedItem(alpha, 'flaky reaper on CI');

  const everywhere = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--all',
    '--query',
    'dependency-checks',
    '--json',
  ]);
  const inRepository = await home.agentBacklog(alpha, [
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
      .parse(everywhere.json())
      .items.map((item) => item.id)
      .sort((left, right) => left - right),
    [inAlpha, inBeta].sort((left, right) => left - right),
  );
  assert.deepEqual(
    itemsResult.parse(inRepository.json()).items.map((item) => item.id),
    [inBeta],
  );
});

test('items list --query that waits too long for the write lock of the search file fails with search_index_busy and says to search again', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  await home.filedItem(alpha, 'contended');
  using holder = open(join(home.path, '.agent-backlog', 'search.sqlite'));
  holder.exec('BEGIN IMMEDIATE');

  const listed = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--query',
    'contended',
    '--json',
  ]);

  assert.deepEqual(listed.refusal(), {
    status: 1,
    stdout: '',
    stderr: {
      status: 'error',
      reason: 'search_index_busy',
      message:
        'Another process kept the search index (~/.agent-backlog/search.sqlite) locked for too long. Search again when it ends.',
      data: {},
      next: [],
    },
  });
});

test('items list --similar with no key, or an empty one, exits 2 and names OPENROUTER_API_KEY, and --query still finds the item', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const { id: item } = await home.filedItem(
    alpha,
    'session ends after token expiry',
  );

  const keys = [undefined, ''] as const;
  const similar = await Array.fromAsync(keys, async (key) => {
    const refused = await home.agentBacklog(
      alpha,
      [
        'items',
        'list',
        '--all',
        '--similar',
        'user is signed out unexpectedly',
        '--json',
      ],
      { OPENROUTER_API_KEY: key },
    );
    return refused.refusal();
  });
  const byWords = await Array.fromAsync(keys, async (key) => {
    const found = await home.agentBacklog(
      alpha,
      ['items', 'list', '--query', 'token', '--json'],
      { OPENROUTER_API_KEY: key },
    );
    return itemsResult.parse(found.json()).items.map(({ id }) => id);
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

test('items list refuses --query with --similar and --limit below 1, and -n alone limits the list', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');

  const both = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--query',
    'docker',
    '--similar',
    'docker',
  ]);
  await home.filedItem(alpha, 'first of two');
  await home.filedItem(alpha, 'second of two');
  const limitAlone = await home.agentBacklog(alpha, [
    'items',
    'list',
    '-n',
    '1',
    '--json',
  ]);
  const zero = await home.agentBacklog(alpha, [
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
  assert.equal(itemsResult.parse(limitAlone.json()).items.length, 1);
  assert.equal(zero.status, 2);
  assert.match(zero.stderr, /--limit takes a positive whole number; got "0"\./);
});

test('items list --query lists the best match first', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const { id: medium } = await home.filedItem(
    alpha,
    'docker build fails on the arm64 runner',
  );
  const { id: best } = await home.filedItem(alpha, 'docker docker');
  const { id: worst } = await home.filedItem(
    alpha,
    'docker build fails on the arm64 runner after the upgrade of the base image',
  );

  const found = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--query',
    'docker',
    '--json',
  ]);

  assert.deepEqual(
    itemsResult.parse(found.json()).items.map((item) => item.id),
    [best, medium, worst],
  );
});

test('items list --item lists the items of the ids in any repository and status, as items list --json prints them, and leaves out ids that do not exist', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const beta = await home.gitRepository('beta');
  const { id: inAlpha } = await home.filedItem(alpha, 'flaky reaper on CI');
  const { id: inBeta } = await home.filedItem(
    beta,
    'docker build fails on arm64',
  );
  const { id: unasked } = await home.filedItem(alpha, 'slow typecheck');
  const done = await home.agentBacklog(beta, [
    'items',
    'complete',
    String(inBeta),
    '--json',
  ]);
  assert.equal(done.status, 0, done.stderr);

  const listed = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--item',
    `${inAlpha},${inBeta},99999`,
    '--json',
  ]);
  const everything = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--all',
    '--json',
  ]);

  assert.equal(listed.status, 0, listed.stderr);
  const { items } = itemsResult.parse(listed.json());
  assert.deepEqual(
    items.map((item) => item.id).sort((left, right) => left - right),
    [inAlpha, inBeta].sort((left, right) => left - right),
  );
  assert.deepEqual(
    items.toSorted((left, right) => left.id - right.id),
    itemsResult
      .parse(everything.json())
      .items.filter((item) => item.id !== unasked)
      .toSorted((left, right) => left.id - right.id),
  );
});

test('items list --item with an existing and a missing ID exits 0 and lists only the existing item, as a consumer that reads a missing ID as not found expects', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const { id: existing } = await home.filedItem(alpha, 'an item that exists');

  const listed = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--item',
    `${existing},99999`,
    '--json',
  ]);

  const result = itemsResult.parse(listed.json());
  assert.deepEqual(
    {
      status: listed.status,
      stderr: listed.stderr,
      keys: Object.keys(z.looseObject({}).parse(listed.json())),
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

test('items list --item keeps only the ids within --repository and --status', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const beta = await home.gitRepository('beta');
  const { id: openInAlpha } = await home.filedItem(alpha, 'flaky reaper on CI');
  const { id: doneInAlpha } = await home.filedItem(alpha, 'slow typecheck');
  const { id: openInBeta } = await home.filedItem(
    beta,
    'docker build fails on arm64',
  );
  const done = await home.agentBacklog(alpha, [
    'items',
    'complete',
    String(doneInAlpha),
    '--json',
  ]);
  assert.equal(done.status, 0, done.stderr);
  const ids = `${openInAlpha},${doneInAlpha},${openInBeta}`;

  const inBeta = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--item',
    ids,
    '--repository',
    'beta',
    '--json',
  ]);
  const open = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--item',
    ids,
    '--status',
    'open',
    '--json',
  ]);

  assert.deepEqual(
    itemsResult.parse(inBeta.json()).items.map((item) => item.id),
    [openInBeta],
  );
  assert.deepEqual(
    itemsResult
      .parse(open.json())
      .items.map((item) => item.id)
      .sort((left, right) => left - right),
    [openInAlpha, openInBeta].sort((left, right) => left - right),
  );
});

test('items list --item with an id that is no positive whole number, a search or --session fails with one invalid_arguments line on stderr', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');

  const notAnId = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--item',
    '12,#13',
    '--json',
  ]);
  const zero = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--item',
    '0',
    '--json',
  ]);
  const withSearch = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--item',
    '12',
    '--query',
    'docker',
    '--json',
  ]);
  const withSession = await home.agentBacklog(alpha, [
    'items',
    'list',
    '--item',
    '12',
    '--session',
    'a-session',
    '--json',
  ]);

  assert.deepEqual(
    [notAnId, zero, withSearch, withSession].map(
      ({ status, stdout, stderr }) => ({ status, stdout, stderr }),
    ),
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

test('items list --json exits quietly with 141 when its reader closes the pipe early', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  await home.filedItem(alpha, 'a pipe reader that stops early');

  // A started Command keeps the pipe open when its stdout is destroyed, so the
  // test spawns the CLI itself.
  const { file, args } = home.command(alpha, [
    'items',
    'list',
    '--all',
    '--json',
  ]);
  const child = spawn(file, args, {
    cwd: alpha,
    env: home.env,
    signal: t.signal,
  });
  child.stdout.destroy();
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const closed: unknown[] = await once(child, 'close');

  assert.equal(closed[0], 141);
  assert.equal(stderr, '');
});
