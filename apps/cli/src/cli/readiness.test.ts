import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { TcpEndpoint } from '@zukhruf/net';
import { HttpServer } from '@zukhruf/net/http';
import type { Environment } from '@zukhruf/process';
import { open } from '@zukhruf/sqlite-open';
import z from 'zod';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import {
  type ListedItem,
  addedConditionsResult,
  conditionResult,
  conditionsResult,
  doctorResult,
  inspectedItemResult,
  itemsResult,
} from '../testing/cli-results.ts';
import { type CliHome, type CliRun, TestedCli } from '../testing/tested-cli.ts';

const CLI = new TestedCli(import.meta.url);

interface Registry extends AsyncDisposable {
  /** Points the npm that the CLI starts at this registry. */
  env: Environment;
  requests: string[];
}

/** The item of a command that read or wrote one. */
const itemIn = (run: CliRun) => inspectedItemResult.parse(run.json()).item;

const itemsIn = (run: CliRun) => itemsResult.parse(run.json()).items;

async function commitAll(home: CliHome, directory: string) {
  await home.git(directory, ['add', '--all']);
  await home.git(directory, [
    ...['-c', 'user.name=test', '-c', 'user.email=test@example.com'],
    ...['commit', '--quiet', '--message', 'commit'],
  ]);
}

/**
 * A registry that knows the given packages and their versions. Any other
 * package is 404, and a package mapped to 500 fails as a broken registry does.
 */
async function fakeRegistry(
  packages: Record<string, string[] | 500>,
): Promise<Registry> {
  const requests: string[] = [];
  const server = await new HttpServer((request, response) => {
    const name = decodeURIComponent((request.url ?? '/').slice(1));
    requests.push(name);
    const versions = packages[name];
    if (versions === 500) {
      response.writeHead(500).end('registry failure');
      return;
    }
    if (versions === undefined) {
      response
        .writeHead(404, { 'content-type': 'application/json' })
        .end('{"error":"Not found"}');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        name,
        'dist-tags': { latest: versions.at(-1) },
        versions: Object.fromEntries(
          versions.map((version) => [version, { name, version }]),
        ),
      }),
    );
  }).serve(new TcpEndpoint());
  return {
    env: {
      npm_config_registry: `${server.origin}/`,
      npm_config_fetch_retries: '0',
      npm_config_update_notifier: 'false',
    },
    requests,
    [Symbol.asyncDispose]: () => server[Symbol.asyncDispose](),
  };
}

function add(title: string, ...flags: string[]) {
  return [
    'items',
    'create',
    '--title',
    title,
    '--kind',
    'debt',
    '--work-type',
    'internal',
    ...flags,
    '--json',
  ];
}

// A clean condition names a registered repository; an item filed there
// registers it, as a read does not.
async function register(home: CliHome, directory: string) {
  const created = await home.agentBacklog(
    directory,
    add('registers the repository'),
  );
  assert.equal(created.status, 0, created.stderr);
}

function readyIds(entries: ListedItem[]) {
  return entries
    .filter((entry) => entry.readiness === 'ready')
    .map((entry) => entry.id);
}

test('an item with no conditions is ready, and an item blocked by an open item waits until that item is done', async (t) => {
  await using home = await CLI.home(t.signal);
  const repo = await home.gitRepository('repo');
  const blocker = itemIn(await home.agentBacklog(repo, add('blocker')));
  const blocked = itemIn(
    await home.agentBacklog(
      repo,
      add('blocked', '--blocked-by', String(blocker.id)),
    ),
  );

  const before = itemsIn(await home.agentBacklog(repo, ['ready', '--json']));
  await home.agentBacklog(repo, [
    'items',
    'complete',
    String(blocker.id),
    '--json',
  ]);
  const after = itemsIn(await home.agentBacklog(repo, ['ready', '--json']));

  assert.equal(blocked.readiness, 'waiting');
  assert.deepEqual(
    before.map((entry) => entry.id),
    [blocker.id],
  );
  assert.deepEqual(readyIds(after), [blocked.id]);
});

test('an item blocked by two open items waits until both are done', async (t) => {
  await using home = await CLI.home(t.signal);
  const repo = await home.gitRepository('repo');
  const first = itemIn(await home.agentBacklog(repo, add('first')));
  const second = itemIn(await home.agentBacklog(repo, add('second')));
  const blocked = itemIn(
    await home.agentBacklog(
      repo,
      add(
        'blocked',
        '--blocked-by',
        String(first.id),
        '--blocked-by',
        String(second.id),
      ),
    ),
  );

  await home.agentBacklog(repo, [
    'items',
    'complete',
    String(first.id),
    '--json',
  ]);
  const oneDone = itemIn(
    await home.agentBacklog(repo, [
      'items',
      'inspect',
      String(blocked.id),
      '--json',
    ]),
  );
  await home.agentBacklog(repo, [
    'items',
    'complete',
    String(second.id),
    '--json',
  ]);
  const bothDone = itemIn(
    await home.agentBacklog(repo, [
      'items',
      'inspect',
      String(blocked.id),
      '--json',
    ]),
  );

  assert.equal(oneDone.conditions.length, 2);
  assert.equal(oneDone.readiness, 'waiting');
  assert.equal(bothDone.readiness, 'ready');
});

test('a blocked-by condition that closes a cycle is refused and stores nothing', async (t) => {
  await using home = await CLI.home(t.signal);
  const repo = await home.gitRepository('repo');
  const first = itemIn(await home.agentBacklog(repo, add('first')));
  const second = itemIn(
    await home.agentBacklog(
      repo,
      add('second', '--blocked-by', String(first.id)),
    ),
  );
  const third = itemIn(
    await home.agentBacklog(
      repo,
      add('third', '--blocked-by', String(second.id)),
    ),
  );

  const refused = await home.agentBacklog(repo, [
    'conditions',
    'add',
    String(first.id),
    '--blocked-by',
    String(third.id),
    '--json',
  ]);

  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /already waits on/);
  const shown = itemIn(
    await home.agentBacklog(repo, [
      'items',
      'inspect',
      String(first.id),
      '--json',
    ]),
  );
  assert.deepEqual(shown.conditions, []);
  assert.equal(shown.readiness, 'ready');
});

test('a published condition is met when npm has a version in the range, and not met when it has none or no such package', async (t) => {
  await using home = await CLI.home(t.signal);
  await using registry = await fakeRegistry({
    '@fake/pkg': ['1.0.0', '1.2.0'],
  });
  const repo = await home.gitRepository('repo');

  const inRange = itemIn(
    await home.agentBacklog(
      repo,
      add('in range', '--published', '@fake/pkg@>=1.1.0'),
      registry.env,
    ),
  );
  const aboveRange = itemIn(
    await home.agentBacklog(
      repo,
      add('above range', '--published', '@fake/pkg@>=2.0.0'),
      registry.env,
    ),
  );
  const missing = itemIn(
    await home.agentBacklog(
      repo,
      add('missing', '--published', '@fake/missing@1'),
      registry.env,
    ),
  );

  assert.equal(inRange.readiness, 'ready');
  const [satisfied] = inRange.conditions;
  assert.equal(satisfied?.state, 'met');
  assert.equal(satisfied.kind, 'published');
  assert.match(satisfied.check?.detail ?? '', /1\.2\.0/);
  assert.equal(aboveRange.readiness, 'waiting');
  assert.equal(aboveRange.conditions[0]?.state, 'not-met');
  assert.equal(missing.readiness, 'waiting');
  assert.equal(missing.conditions[0]?.state, 'not-met');
  const entries = itemsIn(
    await home.agentBacklog(repo, ['ready', '--json'], registry.env),
  );
  assert.deepEqual(
    entries.map((entry) => entry.id),
    [inRange.id],
  );
});

test('a published check that npm cannot answer is unknown, ready shows it apart, and ready reuses the stored answer within its window', async (t) => {
  await using home = await CLI.home(t.signal);
  await using registry = await fakeRegistry({ '@fake/broken': 500 });
  const repo = await home.gitRepository('repo');
  const item = itemIn(
    await home.agentBacklog(
      repo,
      add('broken registry', '--published', '@fake/broken@1'),
      registry.env,
    ),
  );
  const requestsAfterAdd = registry.requests.filter(
    (name) => name === '@fake/broken',
  ).length;

  const entries = itemsIn(
    await home.agentBacklog(repo, ['ready', '--json'], registry.env),
  );

  assert.equal(item.readiness, 'unknown');
  assert.equal(item.conditions[0]?.state, 'unknown');
  assert.deepEqual(
    entries.map((entry) => [entry.id, entry.readiness]),
    [[item.id, 'unknown']],
  );
  assert.deepEqual(
    z
      .array(z.looseObject({ packageName: z.string() }))
      .parse(entries[0]?.unknownConditions)
      .map((condition) => condition.packageName),
    ['@fake/broken'],
  );
  assert.equal(requestsAfterAdd, 1);
  assert.equal(
    registry.requests.filter((name) => name === '@fake/broken').length,
    1,
  );
});

test('a clean condition waits while a matching file is changed or new, ignores files outside its glob, and a new condition is met once they are committed', async (t) => {
  await using home = await CLI.home(t.signal);
  const held = await home.gitRepository('held');
  const repo = await home.gitRepository('repo');
  await register(home, held);
  await mkdir(join(held, 'docs'));
  await mkdir(join(held, 'notes'));
  await writeFile(join(held, 'docs', 'guide.md'), 'first');
  await commitAll(home, held);
  await writeFile(join(held, 'docs', 'guide.md'), 'changed');
  await writeFile(join(held, 'notes', 'new.md'), 'new');

  const changed = itemIn(
    await home.agentBacklog(repo, add('changed', '--clean', 'held:docs/**')),
  );
  const untracked = itemIn(
    await home.agentBacklog(repo, add('new', '--clean', 'held:notes/**')),
  );
  const unrelated = itemIn(
    await home.agentBacklog(repo, add('unrelated', '--clean', 'held:src/**')),
  );
  await commitAll(home, held);
  // A stored answer is kept for a minute, so the test reads the committed
  // repository through a new condition.
  const afterCommit = itemIn(
    await home.agentBacklog(
      repo,
      add('after commit', '--clean', 'held:docs/**'),
    ),
  );

  assert.equal(changed.readiness, 'waiting');
  assert.equal(changed.conditions[0]?.state, 'not-met');
  assert.equal(untracked.readiness, 'waiting');
  assert.equal(unrelated.readiness, 'ready');
  assert.equal(afterCommit.readiness, 'ready');
});

test('a clean condition on a repository whose checkout is gone is unknown, not met', async (t) => {
  await using home = await CLI.home(t.signal);
  const gone = await home.gitRepository('gone');
  const repo = await home.gitRepository('repo');
  await register(home, gone);
  await rm(gone, { recursive: true, force: true });

  const item = itemIn(
    await home.agentBacklog(repo, add('needs gone', '--clean', 'gone:src/**')),
  );

  assert.equal(item.readiness, 'unknown');
  assert.equal(item.conditions[0]?.state, 'unknown');
});

test('an until condition waits until someone marks it met, and keeps the note', async (t) => {
  await using home = await CLI.home(t.signal);
  const repo = await home.gitRepository('repo');
  const item = itemIn(
    await home.agentBacklog(
      repo,
      add('extract', '--event', 'a third copy appears'),
    ),
  );
  const [event] = item.conditions;
  assert.ok(event);

  const resolved = await home.agentBacklog(repo, [
    'conditions',
    'resolve',
    String(event.id),
    '--message',
    'packages/x is the third copy',
    '--json',
  ]);
  const met = itemIn(
    await home.agentBacklog(repo, [
      'items',
      'inspect',
      String(item.id),
      '--json',
    ]),
  );

  assert.equal(item.readiness, 'waiting');
  assert.partialDeepStrictEqual(resolved.json(), {
    outcome: 'resolved',
    condition: { met: { note: 'packages/x is the third copy' } },
  });
  assert.equal(met.readiness, 'ready');
  assert.partialDeepStrictEqual(met.conditions[0], {
    met: { note: 'packages/x is the third copy' },
  });
});

test('an until condition marked met a second time is refused and keeps the first note', async (t) => {
  await using home = await CLI.home(t.signal);
  const repo = await home.gitRepository('repo');
  const item = itemIn(
    await home.agentBacklog(repo, add('extract', '--event', 'a third copy')),
  );
  const [event] = item.conditions;
  assert.ok(event);
  const conditionId = event.id;
  await home.agentBacklog(repo, [
    'conditions',
    'resolve',
    String(conditionId),
    '--message',
    'first',
    '--json',
  ]);

  const same = await home.agentBacklog(repo, [
    'conditions',
    'resolve',
    String(conditionId),
    '--message',
    'first',
    '--json',
  ]);
  const again = await home.agentBacklog(repo, [
    'conditions',
    'resolve',
    String(conditionId),
    '--message',
    'second',
    '--json',
  ]);

  assert.partialDeepStrictEqual(same.json(), { outcome: 'unchanged' });
  assert.equal(again.status, 1);
  assert.equal(again.stdout, '');
  assert.deepEqual(again.refusal().stderr, {
    status: 'error',
    reason: 'condition_already_met',
    message: `Until condition #${conditionId} is already met.`,
    data: {},
    next: [],
  });
  const shown = itemIn(
    await home.agentBacklog(repo, [
      'items',
      'inspect',
      String(item.id),
      '--json',
    ]),
  );
  assert.partialDeepStrictEqual(shown.conditions[0], {
    met: { note: 'first' },
  });
});

test('a blocked-by condition on an item that does not exist is refused as not found and stores nothing', async () => {
  await using folder = await new TemporaryFiles().directory(
    'agent-backlog-ready-',
  );
  const repository = new BacklogRepository(folder.path);
  try {
    const item = repository.create(
      { name: 'alpha', gitCommonDirectory: join(folder.path, 'alpha.git') },
      { title: 'blocked', kind: 'feature', workType: 'internal' },
    );
    const missingId = item.id + 1;

    assert.throws(
      () =>
        repository.conditions.add(item.id, [
          { kind: 'blocked-by', blockingItemId: missingId },
        ]),
      {
        name: 'BacklogItemNotFoundError',
        message: `Backlog item #${missingId} was not found.`,
      },
    );
    assert.deepEqual(repository.conditions.list([item.id]), []);
  } finally {
    repository.close();
  }
});

test('a decision waits among the open decisions until the user answers, and the answer is kept word for word', async (t) => {
  await using home = await CLI.home(t.signal);
  const repo = await home.gitRepository('repo');
  const item = itemIn(await home.agentBacklog(repo, add('clock')));
  const answer = '  Backlog, "not now" — after #12  ';

  const openDecisions = [
    'conditions',
    'list',
    '--kind',
    'decision',
    '--state',
    'not-met',
    '--json',
  ];

  const asked = addedConditionsResult.parse(
    (
      await home.agentBacklog(repo, [
        'conditions',
        'add',
        String(item.id),
        '--question',
        'Make ContextEngine take a clock now?',
        '--json',
      ])
    ).json(),
  );
  const [question] = asked.conditions;
  assert.ok(question);
  const queue = conditionsResult.parse(
    (await home.agentBacklog(repo, openDecisions)).json(),
  ).conditions;
  await home.agentBacklog(repo, [
    'conditions',
    'resolve',
    String(question.id),
    '--message',
    answer,
    '--json',
  ]);
  const decided = itemIn(
    await home.agentBacklog(repo, [
      'items',
      'inspect',
      String(item.id),
      '--json',
    ]),
  );
  const queueAfter = conditionsResult.parse(
    (await home.agentBacklog(repo, openDecisions)).json(),
  ).conditions;

  assert.equal(asked.outcome, 'added');
  assert.equal(asked.item.readiness, 'waiting');
  assert.deepEqual(
    queue.map((decision) => [decision.itemId, decision.question]),
    [[item.id, 'Make ContextEngine take a clock now?']],
  );
  assert.equal(decided.readiness, 'ready');
  assert.partialDeepStrictEqual(decided.conditions[0], {
    answer: { text: answer },
  });
  assert.deepEqual(queueAfter, []);
});

test('ready marks the items that became ready since the last ready', async (t) => {
  await using home = await CLI.home(t.signal);
  const repo = await home.gitRepository('repo');
  const free = itemIn(await home.agentBacklog(repo, add('free')));
  const held = itemIn(
    await home.agentBacklog(repo, add('held', '--event', 'the release ships')),
  );
  const [release] = held.conditions;
  assert.ok(release);
  const newly = (entries: ListedItem[]) =>
    entries
      .filter((entry) => entry.newlyReady === true)
      .map((entry) => entry.id);

  const first = itemsIn(await home.agentBacklog(repo, ['ready', '--json']));
  const second = itemsIn(await home.agentBacklog(repo, ['ready', '--json']));
  await home.agentBacklog(repo, [
    'conditions',
    'resolve',
    String(release.id),
    '--message',
    'shipped',
    '--json',
  ]);
  const third = itemsIn(await home.agentBacklog(repo, ['ready', '--json']));

  assert.deepEqual(newly(first), [free.id]);
  assert.deepEqual(newly(second), []);
  assert.deepEqual(newly(third), [held.id]);
  assert.deepEqual(
    readyIds(third).sort((left, right) => left - right),
    [free.id, held.id].sort((left, right) => left - right),
  );
});

test('items list shows the readiness of every item and hides none, done items included', async (t) => {
  await using home = await CLI.home(t.signal);
  const repo = await home.gitRepository('repo');
  const done = itemIn(await home.agentBacklog(repo, add('done')));
  const waiting = itemIn(
    await home.agentBacklog(repo, add('waiting', '--event', 'later')),
  );
  const ready = itemIn(await home.agentBacklog(repo, add('ready')));
  await home.agentBacklog(repo, [
    'items',
    'complete',
    String(done.id),
    '--json',
  ]);

  const items = itemsIn(
    await home.agentBacklog(repo, ['items', 'list', '--json']),
  );

  assert.deepEqual(
    items
      .toSorted((left, right) => left.id - right.id)
      .map((item) => [item.id, item.readiness]),
    [
      [done.id, 'done'],
      [waiting.id, 'waiting'],
      [ready.id, 'ready'],
    ],
  );
});

test('doctor reports a missing package, an unreadable checkout, a condition not met after 30 days, and trigger prose without a condition', async (t) => {
  await using home = await CLI.home(t.signal);
  await using registry = await fakeRegistry({ '@fake/pkg': ['1.0.0'] });
  const repo = await home.gitRepository('repo');
  const gone = await home.gitRepository('gone');
  await register(home, gone);
  const missing = itemIn(
    await home.agentBacklog(
      repo,
      add('missing', '--published', '@fake/missing@1'),
      registry.env,
    ),
  );
  await home.agentBacklog(
    repo,
    add('present', '--published', '@fake/pkg@1'),
    registry.env,
  );
  const cleanGone = itemIn(
    await home.agentBacklog(repo, add('clean gone', '--clean', 'gone:src/**')),
  );
  await rm(gone, { recursive: true, force: true });
  const old = itemIn(
    await home.agentBacklog(repo, add('old', '--event', 'someday')),
  );
  const prose = itemIn(
    await home.agentBacklog(
      repo,
      add('prose', '--description', 'Trigger: a third copy appears.'),
    ),
  );
  await home.agentBacklog(
    repo,
    add(
      'filed',
      '--description',
      'Trigger: a third copy appears.',
      '--event',
      'a third copy appears',
    ),
  );
  // No command sets the time a condition was added, so the test moves it
  // back 31 days in the database itself.
  {
    using database = open(join(home.path, '.agent-backlog', 'backlog.sqlite'));
    database
      .prepare(
        `UPDATE conditions
         SET created_at_ms = created_at_ms - 31 * 24 * 60 * 60 * 1000
         WHERE item_id = ? AND kind = 'until'`,
      )
      .run(old.id);
  }

  const report = await home.agentBacklog(
    repo,
    ['doctor', '--json'],
    registry.env,
  );

  const { checks } = doctorResult.parse(report.json());
  const namedCheck = (label: string) => {
    const found = checks.find((check) => check.label === label);
    assert.ok(found, `doctor has no check "${label}"`);
    return found;
  };
  const publishedCheck = namedCheck('Published conditions');
  const cleanCheck = namedCheck('Clean conditions');
  const waitCheck = namedCheck('Long waits');
  const proseCheck = namedCheck('Trigger prose');
  assert.equal(publishedCheck.status, 'warn');
  assert.match(
    publishedCheck.detail,
    new RegExp(`@fake/missing.*#${missing.id}\\b`),
  );
  assert.doesNotMatch(publishedCheck.detail, /@fake\/pkg/);
  assert.equal(cleanCheck.status, 'warn');
  assert.match(cleanCheck.detail, new RegExp(`#${cleanGone.id} names gone`));
  assert.equal(waitCheck.status, 'warn');
  assert.match(waitCheck.detail, new RegExp(`#${old.id} \\(until\\)`));
  assert.doesNotMatch(waitCheck.detail, new RegExp(`#${missing.id}\\b`));
  assert.equal(proseCheck.status, 'warn');
  assert.match(
    proseCheck.detail,
    new RegExp(`1 open item says .*: #${prose.id}$`),
  );
});

test('removing a met published condition leaves readiness to the conditions that remain (#8736)', async (t) => {
  await using home = await CLI.home(t.signal);
  await using registry = await fakeRegistry({ '@fake/pkg': ['1.0.0'] });
  const repo = await home.gitRepository('repo');
  const item = itemIn(
    await home.agentBacklog(
      repo,
      add(
        'two conditions',
        '--published',
        '@fake/pkg@1',
        '--event',
        'the review lands',
      ),
      registry.env,
    ),
  );
  const published = item.conditions.find(
    (condition) => condition.kind === 'published',
  );
  assert.ok(published);
  const event = item.conditions.find((condition) => condition.kind === 'until');
  assert.ok(event);

  const removed = conditionResult.parse(
    (
      await home.agentBacklog(
        repo,
        ['conditions', 'remove', String(published.id), '--json'],
        registry.env,
      )
    ).json(),
  );
  const stillWaiting = itemIn(
    await home.agentBacklog(repo, [
      'items',
      'inspect',
      String(item.id),
      '--json',
    ]),
  );
  await home.agentBacklog(repo, [
    'conditions',
    'resolve',
    String(event.id),
    '--message',
    'it landed',
    '--json',
  ]);
  const ready = itemsIn(await home.agentBacklog(repo, ['ready', '--json']));

  assert.equal(published.state, 'met');
  assert.equal(item.readiness, 'waiting');
  assert.deepEqual(
    {
      outcome: removed.outcome,
      id: removed.condition.id,
      next: removed.next,
    },
    {
      outcome: 'removed',
      id: published.id,
      next: [
        {
          command: `agent-backlog items inspect ${item.id}`,
          argv: ['items', 'inspect', String(item.id)],
        },
      ],
    },
  );
  assert.deepEqual(
    {
      readiness: stillWaiting.readiness,
      kinds: stillWaiting.conditions.map((condition) => condition.kind),
    },
    { readiness: 'waiting', kinds: ['until'] },
  );
  assert.deepEqual(readyIds(ready), [item.id]);
});
