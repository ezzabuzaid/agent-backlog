import assert from 'node:assert/strict';
import { type Socket, connect } from 'node:net';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';

import { TemporaryFiles } from '@zukhruf/fs';
import { TcpEndpoint } from '@zukhruf/net';
import { HttpServer } from '@zukhruf/net/http';

import {
  BacklogItemNotFoundError,
  BlockedByCycleError,
  type ConditionInput,
  ConditionNotFoundError,
  type ItemSearch,
  type RemovedCondition,
  RepositoryNotFoundError,
  readinessOf,
} from '@agent-backlog/backlog';
import { BacklogRepository } from '@agent-backlog/backlog-store';

import {
  RemoteBacklog,
  ServerNotAnsweringError,
  serveBacklog,
} from './index.ts';

const text2sql = {
  name: 'text2sql',
  gitCommonDirectory: '/tmp/text2sql/.git',
};

/**
 * The searches of the server: the items whose title holds the words, and for
 * `similar` the same by words, with the warning that says so.
 */
function titleSearch(store: BacklogRepository): ItemSearch {
  const matching = (words: string) =>
    store
      .list()
      .filter((item) => item.title.includes(words))
      .map((item) => item.id);
  return {
    keywords: (words) => matching(words),
    similar: (text, _filters, limit) => ({
      found: 'by words',
      ids: matching(text).slice(0, limit),
      warning: {
        name: 'KeywordsOnlyWarning',
        code: 'AGENT_BACKLOG_SIMILAR_BY_WORDS_ONLY',
        message: 'by words alone',
      },
    }),
  };
}

/** A store over a temporary database, served on a free port of 127.0.0.1, and a client of that server. */
async function servedBacklog() {
  const stack = new AsyncDisposableStack();
  try {
    const folder = stack.use(
      await new TemporaryFiles().directory('backlog-remote-'),
    );
    const store = new BacklogRepository(folder.path);
    stack.defer(() => store.close());
    const serving = stack.use(
      await new HttpServer(serveBacklog(store, titleSearch(store))).serve(
        new TcpEndpoint(),
      ),
    );
    const remote = new RemoteBacklog(serving.origin);
    const moved = stack.move();
    return {
      store,
      remote,
      origin: serving.origin,
      [Symbol.asyncDispose]: () => moved.disposeAsync(),
    };
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}

/**
 * A TCP front of `origin` on a free port of 127.0.0.1 that pipes each
 * connection to it, except the first: `first` destroys that one when its
 * request comes ('request'), or after the server answered it, before the
 * answer reaches the client ('answer').
 */
async function frontOf(origin: string, first: 'request' | 'answer') {
  const target = new URL(origin);
  const sockets = new Set<Socket>();
  let connections = 0;
  const listener = await new TcpEndpoint().listen((client) => {
    connections += 1;
    const upstream = connect(Number(target.port), target.hostname);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => {});
    }
    if (connections === 1 && first === 'request') {
      client.once('data', () => {
        client.destroy();
        upstream.destroy();
      });
      return;
    }
    client.pipe(upstream);
    if (connections === 1) {
      upstream.once('data', () => {
        client.destroy();
        upstream.destroy();
      });
      return;
    }
    upstream.pipe(client);
  });
  return {
    origin: `http://${listener.address.address}:${listener.address.port}`,
    connections: () => connections,
    [Symbol.asyncDispose]: async () => {
      const closing = listener.close();
      for (const socket of sockets) socket.destroy();
      await closing;
    },
  };
}

test('every operation answers over HTTP as the store answers it', async () => {
  await using backlog = await servedBacklog();
  const { store, remote } = backlog;
  const by = { session: 'session-a', action: 'add' } as const;

  const registered = await remote.registerRepository(text2sql);
  assert.deepEqual(registered, store.getRepository(String(registered.id)));
  assert.deepEqual(
    await remote.getRepository('text2sql'),
    store.getRepository('text2sql'),
  );
  assert.deepEqual(
    await remote.findRepositoryByGitCommonDirectory(
      text2sql.gitCommonDirectory,
    ),
    store.findRepositoryByGitCommonDirectory(text2sql.gitCommonDirectory),
  );
  assert.equal(
    await remote.findRepositoryByGitCommonDirectory('/tmp/none/.git'),
    null,
  );

  const created = await remote.create(
    text2sql,
    { title: 'Cache the schema', kind: 'feature', workType: 'business' },
    [{ kind: 'until', text: 'a third consumer' }],
    by,
  );
  assert.deepEqual(created, store.get(created.id));
  const plain = await remote.create(text2sql, {
    title: 'Trigger only in prose',
    description: 'Trigger: when the cache misses',
    kind: 'debt',
    workType: 'internal',
  });
  assert.deepEqual(plain, store.get(plain.id));

  const updated = await remote.update(
    created.id,
    { title: 'Cache the schema per connection' },
    { session: 'session-a', action: 'update' },
  );
  assert.deepEqual(updated, store.get(created.id));

  await remote.conditions.add(
    created.id,
    [
      { kind: 'decision', question: 'Per connection or per pool?' },
      { kind: 'published', packageName: '@zukhruf/rpc', range: '^0.8.0' },
    ],
    { session: 'session-a', action: 'wait' },
  );
  assert.deepEqual(
    await remote.conditions.openDecisions(undefined),
    store.conditions.openDecisions(undefined),
  );
  assert.deepEqual(
    await remote.conditions.openDecisions(registered.id),
    store.conditions.openDecisions(registered.id),
  );
  assert.equal(
    await remote.conditions.answer(created.id, 'Per connection', {
      session: 'session-a',
      action: 'decide',
    }),
    undefined,
  );

  const conditions = await remote.conditions.list([created.id]);
  assert.deepEqual(conditions, store.conditions.list([created.id]));
  assert.deepEqual(await remote.conditions.list(), store.conditions.list());
  const until = conditions.find((condition) => condition.kind === 'until');
  const published = conditions.find(
    (condition) => condition.kind === 'published',
  );
  assert.ok(until && published);

  assert.equal(
    await remote.conditions.markMet(until.id, 'packages/x is the third copy', {
      session: 'session-a',
      action: 'met',
    }),
    created.id,
  );
  const check = await remote.conditions.saveCheck(published, {
    state: 'met',
    detail: '0.8.352 is published',
  });
  assert.deepEqual(
    check,
    store.conditions
      .list([created.id])
      .filter((condition) => condition.kind === 'published')
      .find((condition) => condition.id === published.id)?.check,
  );

  assert.deepEqual(
    await remote.conditions.markReady([created.id, plain.id], [created.id]),
    [created.id],
  );
  assert.deepEqual(
    await remote.conditions.markReady([created.id, plain.id], [created.id]),
    store.conditions.markReady([created.id, plain.id], [created.id]),
  );
  assert.deepEqual(
    await remote.conditions.listTriggerProseWithoutConditions(),
    store.conditions.listTriggerProseWithoutConditions(),
  );
  const before = store.conditions.nowMs();
  const now = await remote.conditions.nowMs();
  assert.ok(before <= now && now <= store.conditions.nowMs());

  assert.deepEqual(await remote.get(created.id), store.get(created.id));
  assert.deepEqual(await remote.list(), store.list());
  assert.deepEqual(
    await remote.list({ kind: 'debt' }),
    store.list({ kind: 'debt' }),
  );
  assert.deepEqual(
    await remote.listIds([plain.id, created.id]),
    store.listIds([plain.id, created.id]),
  );
  assert.deepEqual(
    await remote.items([plain.id, created.id, 999]),
    store.items([plain.id, created.id, 999]),
  );
  assert.deepEqual(
    await remote.listWrittenBy('session-a'),
    store.listWrittenBy('session-a'),
  );
  assert.deepEqual(
    await remote.listWrittenBy('session-a', { kind: 'debt' }),
    store.listWrittenBy('session-a', { kind: 'debt' }),
  );
  assert.deepEqual(
    await remote.eventsOf('session-a', [created.id, plain.id]),
    store.eventsOf('session-a', [created.id, plain.id]),
  );

  const done = await remote.setStatus(created.id, 'done', {
    session: 'session-a',
    action: 'done',
  });
  assert.deepEqual(done, store.get(created.id));
  assert.deepEqual(await remote.stats(undefined, 0), store.stats(undefined, 0));
  assert.deepEqual(
    await remote.stats(registered.id, 0),
    store.stats(registered.id, 0),
  );
  assert.deepEqual(await remote.listRepositories(), store.listRepositories());
  assert.deepEqual(await remote.diagnose(), store.diagnose());

  const moved = await remote.moveRepository('text2sql', {
    name: 'text2sql',
    gitCommonDirectory: '/tmp/text2sql-moved/.git',
  });
  assert.deepEqual(moved, store.getRepository(String(registered.id)));
  assert.equal(moved.gitCommonDirectory, '/tmp/text2sql-moved/.git');

  const kept = store.get(plain.id);
  const removed = await remote.remove(plain.id);
  assert.deepEqual(removed, kept);
  assert.throws(() => store.get(plain.id), BacklogItemNotFoundError);
});

test('an error of the store reaches the client as the same class with the same message', async () => {
  await using backlog = await servedBacklog();
  const { store, remote } = backlog;

  const local = captured(() => store.get(404));
  const overHttp = await remote.get(404).then(
    () => undefined,
    (error: unknown) => error,
  );

  assert.ok(overHttp instanceof BacklogItemNotFoundError);
  assert.ok(local instanceof BacklogItemNotFoundError);
  assert.equal(overHttp.message, local.message);
  assert.equal(overHttp.name, 'BacklogItemNotFoundError');
  await assert.rejects(remote.getRepository('nowhere'), {
    constructor: RepositoryNotFoundError,
    message: 'Repository "nowhere" was not found.',
  });
  await assert.rejects(remote.conditions.markMet(404, 'note'), {
    constructor: ConditionNotFoundError,
    message: 'No until condition #404 was found.',
  });
});

test('a write over HTTP records the event of the session that made it', async () => {
  await using backlog = await servedBacklog();
  const { store, remote } = backlog;

  const item = await remote.create(
    text2sql,
    { title: 'Filed from the other machine', kind: 'risk', workType: 'change' },
    [],
    { session: 'session-mac', action: 'add' },
  );
  await remote.setStatus(item.id, 'done', {
    session: 'session-mac',
    action: 'done',
  });

  const events = store.eventsOf('session-mac', [item.id]);
  assert.deepEqual(
    events[item.id]?.map((event) => event.action),
    ['add', 'done'],
  );
  assert.deepEqual(store.listWrittenBy('session-mac'), [store.get(item.id)]);
});

test('the server answers only the operations of the backlog, by POST', async () => {
  await using backlog = await servedBacklog();
  const { store, origin } = backlog;

  const close = await fetch(new URL('/backlog/close', origin), {
    method: 'POST',
    body: '[]',
  });
  const read = await fetch(new URL('/backlog/list', origin));
  const notJson = await fetch(new URL('/backlog/list', origin), {
    method: 'POST',
    body: '{"filters":{}}',
  });

  assert.equal(close.status, 404);
  assert.equal(read.status, 405);
  assert.equal(notJson.status, 400);
  assert.deepEqual(store.list(), []);
  assert.equal(store.diagnose().integrityMessages[0], 'ok');
});

function captured(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

test('a search runs on the server and answers its ids, and how it found them', async () => {
  await using backlog = await servedBacklog();
  const { store, remote } = backlog;
  const cache = store.create(text2sql, {
    title: 'Cache the schema',
    kind: 'feature',
    workType: 'business',
  });
  store.create(text2sql, {
    title: 'Rename the table',
    kind: 'debt',
    workType: 'internal',
  });

  const keywords = await remote.search.keywords('Cache', {});
  const similar = await remote.search.similar('Cache', {}, 5);

  assert.deepEqual(keywords, [cache.id]);
  assert.deepEqual(similar, {
    found: 'by words',
    ids: [cache.id],
    warning: {
      name: 'KeywordsOnlyWarning',
      code: 'AGENT_BACKLOG_SIMILAR_BY_WORDS_ONLY',
      message: 'by words alone',
    },
  });
});

test('a search by meaning answers its warning, and none when every item has a vector', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-remote-');
  const store = new BacklogRepository(folder.path);
  try {
    const search: ItemSearch = {
      keywords: () => [],
      similar: (text) => ({
        found: 'by meaning and words',
        ids: [1],
        warning:
          text === 'every item has a vector'
            ? undefined
            : {
                name: 'MissingVectorsWarning',
                code: 'AGENT_BACKLOG_SIMILAR_MISSING_VECTORS',
                message: '2 items have no vector yet',
              },
      }),
    };
    await using serving = await new HttpServer(
      serveBacklog(store, search),
    ).serve(new TcpEndpoint());
    const remote = new RemoteBacklog(serving.origin);

    const missing = await remote.search.similar('cache', {}, 5);
    const complete = await remote.search.similar(
      'every item has a vector',
      {},
      5,
    );

    assert.deepEqual(missing, {
      found: 'by meaning and words',
      ids: [1],
      warning: {
        name: 'MissingVectorsWarning',
        code: 'AGENT_BACKLOG_SIMILAR_MISSING_VECTORS',
        message: '2 items have no vector yet',
      },
    });
    assert.deepEqual(complete, {
      found: 'by meaning and words',
      ids: [1],
      warning: undefined,
    });
  } finally {
    store.close();
  }
});

test('a client of a URL where no server listens fails with one line that names the URL', async () => {
  const origin = await (async () => {
    await using serving = await new HttpServer(() => {}).serve(
      new TcpEndpoint(),
    );
    return serving.origin;
  })();
  const remote = new RemoteBacklog(origin);

  const listing = remote.list();

  await assert.rejects(listing, (error: unknown) => {
    assert.ok(error instanceof ServerNotAnsweringError);
    assert.equal(
      error.message,
      `agent-backlog server at ${new URL(origin).origin} does not answer`,
    );
    return true;
  });
});

test('a read whose first connection drops before an answer is sent again and answers', async () => {
  await using backlog = await servedBacklog();
  const { store, origin } = backlog;
  const created = store.create(text2sql, {
    title: 'Cache the schema',
    kind: 'feature',
    workType: 'business',
  });
  await using front = await frontOf(origin, 'request');
  const remote = new RemoteBacklog(front.origin);

  const items = await remote.list();

  assert.deepEqual(items, [created]);
  assert.equal(front.connections(), 2);
});

test('a write whose connection was refused is sent again when the server listens, and applied once', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-remote-');
  const store = new BacklogRepository(folder.path);
  try {
    const port = await (async () => {
      await using serving = await new HttpServer(() => {}).serve(
        new TcpEndpoint(),
      );
      return Number(new URL(serving.origin).port);
    })();
    const remote = new RemoteBacklog(`http://127.0.0.1:${port}`);

    const creating = remote.create(text2sql, {
      title: 'Cache the schema',
      kind: 'feature',
      workType: 'business',
    });
    // The first send is refused at once; the second goes 300 ms after it.
    await setTimeout(100);
    await using _serving = await new HttpServer(
      serveBacklog(store, titleSearch(store)),
    ).serve(new TcpEndpoint({ host: '127.0.0.1', port }));
    const created = await creating;

    assert.deepEqual(store.list(), [created]);
  } finally {
    store.close();
  }
});

test('a write whose request reached the server is not sent again when its answer is lost', async () => {
  await using backlog = await servedBacklog();
  const { store, origin } = backlog;
  await using front = await frontOf(origin, 'answer');
  const remote = new RemoteBacklog(front.origin);

  const creating = remote.create(text2sql, {
    title: 'Cache the schema',
    kind: 'feature',
    workType: 'business',
  });

  await assert.rejects(creating, ServerNotAnsweringError);
  assert.equal(store.list().length, 1);
  assert.equal(front.connections(), 1);
});

/** The kind of a removed condition, and what it waited on or what met it. */
function kindAndDetail(condition: RemovedCondition) {
  switch (condition.kind) {
    case 'blocked-by':
      return [condition.kind, condition.blockingItemId];
    case 'published':
    case 'clean':
      return [condition.kind, condition.check?.detail];
    case 'until':
      return [condition.kind, condition.met?.note];
    case 'decision':
      return [condition.kind, condition.answer?.text];
  }
}

test('removing a condition of each kind answers it as it was, with its check, note or answer, and leaves no row of it', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-remote-');
  const store = new BacklogRepository(folder.path);
  try {
    const repository = store.registerRepository(text2sql);
    const blocking = store.create(text2sql, {
      title: 'Publish the parser',
      kind: 'feature',
      workType: 'internal',
    });
    const item = store.create(
      text2sql,
      { title: 'Adopt the parser', kind: 'feature', workType: 'internal' },
      [
        { kind: 'blocked-by', blockingItemId: blocking.id },
        { kind: 'published', packageName: '@zukhruf/rpc', range: '^0.8.0' },
        { kind: 'clean', repositoryId: repository.id, glob: 'src/**' },
        { kind: 'until', text: 'a third consumer' },
        { kind: 'decision', question: 'Per connection or per pool?' },
      ],
    );
    for (const condition of store.conditions.list([item.id])) {
      if (condition.kind === 'published' || condition.kind === 'clean') {
        store.conditions.saveCheck(condition, {
          state: 'met',
          detail: 'checked',
        });
      }
      if (condition.kind === 'until') {
        store.conditions.markMet(condition.id, 'packages/x is the third copy');
      }
    }
    store.conditions.answer(item.id, 'Per connection');
    const before = store.conditions.list([item.id]);

    const removed = before.map((condition) =>
      store.conditions.remove(condition.id),
    );

    assert.deepEqual(
      removed,
      before.map((condition, index) => ({
        ...condition,
        removedAtMs: removed[index]?.removedAtMs,
      })),
    );
    assert.deepEqual(Object.fromEntries(removed.map(kindAndDetail)), {
      'blocked-by': blocking.id,
      published: 'checked',
      clean: 'checked',
      until: 'packages/x is the third copy',
      decision: 'Per connection',
    });
    assert.deepEqual(store.conditions.list([item.id]), []);
    // A kind row, check, met note or answer left behind would name a
    // condition row that is gone: a foreign key violation.
    assert.equal(store.diagnose().foreignKeyViolationCount, 0);
    assert.ok(removed.every((condition) => condition.removedAtMs > 0));
  } finally {
    store.close();
  }
});

test('an unknown or removed condition id is refused with ConditionNotFoundError, locally and over HTTP', async () => {
  await using backlog = await servedBacklog();
  const { store, remote } = backlog;
  const item = store.create(
    text2sql,
    { title: 'Cache the schema', kind: 'feature', workType: 'business' },
    [{ kind: 'until', text: 'a third consumer' }],
  );
  const [until] = store.conditions.list([item.id]);
  assert.ok(until);
  store.conditions.remove(until.id);

  const local = captured(() => store.conditions.remove(404));
  const removedAgain = captured(() => store.conditions.remove(until.id));

  assert.ok(local instanceof ConditionNotFoundError);
  assert.equal(local.message, 'No condition #404 was found.');
  assert.ok(removedAgain instanceof ConditionNotFoundError);
  await assert.rejects(remote.conditions.remove(404), {
    constructor: ConditionNotFoundError,
    message: 'No condition #404 was found.',
  });
});

test('a removal over HTTP answers the condition as it was and records the event of the session that made it', async () => {
  await using backlog = await servedBacklog();
  const { store, remote } = backlog;
  const item = store.create(
    text2sql,
    { title: 'Cache the schema', kind: 'feature', workType: 'business' },
    [{ kind: 'decision', question: 'Per connection or per pool?' }],
  );
  store.conditions.answer(item.id, 'Per connection');
  const [decision] = store.conditions.list([item.id]);
  assert.ok(decision);

  const removed = await remote.conditions.remove(decision.id, {
    session: 'session-mac',
    action: 'remove-condition',
  });

  assert.deepEqual(removed, {
    ...decision,
    removedAtMs: removed.removedAtMs,
  });
  assert.ok(removed.removedAtMs >= decision.createdAtMs);
  const events = store.eventsOf('session-mac', [item.id]);
  assert.deepEqual(
    events[item.id]?.map((event) => event.action),
    ['remove-condition'],
  );
});

test('an item whose only unmet condition is removed is ready, and newly ready', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-remote-');
  const store = new BacklogRepository(folder.path);
  try {
    const item = store.create(
      text2sql,
      { title: 'Cache the schema', kind: 'feature', workType: 'business' },
      [{ kind: 'until', text: 'a third consumer' }],
    );
    const [until] = store.conditions.list([item.id]);
    assert.ok(until?.kind === 'until' && until.met === null);
    const waitingMarks = store.conditions.markReady([item.id], []);

    store.conditions.remove(until.id);

    const conditions = store.conditions.list([item.id]);
    assert.deepEqual(waitingMarks, []);
    assert.deepEqual(conditions, []);
    assert.equal(readinessOf(store.get(item.id), []), 'ready');
    assert.deepEqual(store.conditions.markReady([item.id], [item.id]), [
      item.id,
    ]);
  } finally {
    store.close();
  }
});

test('removing a blocked-by condition lets the reverse condition in, which was a cycle before', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-remote-');
  const store = new BacklogRepository(folder.path);
  try {
    const first = store.create(text2sql, {
      title: 'Publish the parser',
      kind: 'feature',
      workType: 'internal',
    });
    const second = store.create(
      text2sql,
      { title: 'Adopt the parser', kind: 'feature', workType: 'internal' },
      [{ kind: 'blocked-by', blockingItemId: first.id }],
    );
    const reverse: ConditionInput[] = [
      { kind: 'blocked-by', blockingItemId: second.id },
    ];
    assert.throws(
      () => store.conditions.add(first.id, reverse),
      BlockedByCycleError,
    );
    const [edge] = store.conditions.list([second.id]);
    assert.ok(edge);

    store.conditions.remove(edge.id);
    store.conditions.add(first.id, reverse);

    assert.deepEqual(
      store.conditions
        .list([first.id, second.id])
        .map((condition) =>
          condition.kind === 'blocked-by'
            ? [condition.itemId, condition.blockingItemId]
            : [],
        ),
      [[first.id, second.id]],
    );
  } finally {
    store.close();
  }
});
