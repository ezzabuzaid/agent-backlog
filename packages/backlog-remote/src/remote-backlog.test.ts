import assert from 'node:assert/strict';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { type Socket, connect } from 'node:net';
import { test } from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { TcpEndpoint } from '@zukhruf/net';
import { HttpServer } from '@zukhruf/net/http';
import { open } from '@zukhruf/sqlite-open';
import z from 'zod';

import {
  type Backlog,
  BacklogItemNotFoundError,
  type BacklogViews,
  BlockedByCycleError,
  BlockingItemRemovalError,
  CompletedIntoCycleError,
  CompletedIntoItemRemovalError,
  CompletedIntoItselfError,
  type ConditionInput,
  ConditionNotFoundError,
  ConditionedItem,
  type ItemQuery,
  type ItemSearch,
  type RanCheck,
  type ReadyAnswer,
  type RemovedCondition,
  RepositoryNotFoundError,
  type SessionWrite,
  type ViewScope,
} from '@agent-backlog/backlog';
import { BacklogRepository } from '@agent-backlog/backlog-store';
import { StoredViews } from '@agent-backlog/readiness';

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

/**
 * A store over a temporary database with its views, served on a free port
 * of 127.0.0.1, and a client of that server; `posts` lists the path of each
 * request the server took.
 */
async function servedBacklog() {
  const stack = new AsyncDisposableStack();
  try {
    const folder = stack.use(
      await new TemporaryFiles().directory('backlog-remote-'),
    );
    const store = new BacklogRepository(folder.path);
    stack.defer(() => store.close());
    const search = titleSearch(store);
    const views = new StoredViews(store, search);
    const listener = serveBacklog(store, search, views);
    const posts: string[] = [];
    const serving = stack.use(
      await new HttpServer((request, response) => {
        posts.push(request.url ?? '');
        return listener(request, response);
      }).serve(new TcpEndpoint()),
    );
    const remote = new RemoteBacklog(serving.origin);
    const moved = stack.move();
    return {
      store,
      views,
      remote,
      posts,
      origin: serving.origin,
      [Symbol.asyncDispose]: () => moved.disposeAsync(),
    };
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}

/**
 * A TCP front of `origin` that pipes each connection to it, except the first:
 * `cut` destroys that one when its request comes ('request'), or after the
 * server answered it, before the answer reaches the client ('answer').
 */
class CuttingFront {
  readonly #target: URL;
  readonly #cut: 'request' | 'answer';
  readonly #sockets = new Set<Socket>();
  #connections = 0;

  constructor(origin: string, cut: 'request' | 'answer') {
    this.#target = new URL(origin);
    this.#cut = cut;
  }

  /** Listens on a free port of 127.0.0.1 until the result is disposed. */
  async listen() {
    const listener = await new TcpEndpoint().listen((client) =>
      this.#accept(client),
    );
    return {
      origin: `http://${listener.address.address}:${listener.address.port}`,
      connections: () => this.#connections,
      [Symbol.asyncDispose]: async () => {
        const closing = listener.close();
        for (const socket of this.#sockets) socket.destroy();
        await closing;
      },
    };
  }

  #accept(client: Socket): void {
    this.#connections += 1;
    const isFirst = this.#connections === 1;
    const upstream = connect(Number(this.#target.port), this.#target.hostname);
    for (const socket of [client, upstream]) {
      this.#sockets.add(socket);
      socket.on('error', () => {});
    }
    const destroyBoth = () => {
      client.destroy();
      upstream.destroy();
    };
    if (isFirst && this.#cut === 'request') {
      client.once('data', destroyBoth);
      return;
    }
    client.pipe(upstream);
    if (isFirst) {
      upstream.once('data', destroyBoth);
      return;
    }
    upstream.pipe(client);
  }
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

  const created = store.create(
    text2sql,
    { title: 'Cache the schema', kind: 'feature', workType: 'business' },
    [{ kind: 'until', text: 'a third consumer' }],
    by,
  );
  const plain = store.create(text2sql, {
    title: 'Trigger only in prose',
    description: 'Trigger: when the cache misses',
    kind: 'debt',
    workType: 'internal',
  });

  const updated = await remote.update(
    created.id,
    { title: 'Cache the schema per connection' },
    { session: 'session-a', action: 'update' },
  );
  assert.deepEqual(updated, store.get(created.id));

  store.conditions.add(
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
  assert.deepEqual(
    await Promise.all([
      remote.conditions.answer(created.id, 'Per connection', {
        session: 'session-a',
        action: 'decide',
      }),
    ]),
    [undefined],
  );

  const conditions = await remote.conditions.list([created.id]);
  assert.deepEqual(conditions, store.conditions.list([created.id]));
  assert.deepEqual(await remote.conditions.list(), store.conditions.list());
  const until = conditions.find((condition) => condition.kind === 'until');
  const published = conditions.find(
    (condition) => condition.kind === 'published',
  );
  assert.ok(until);
  assert.ok(published);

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
    await remote.conditions.listTriggerProseWithoutConditions(),
    store.conditions.listTriggerProseWithoutConditions(),
  );
  const before = store.conditions.nowMs();
  const now = await remote.conditions.nowMs();
  assert.ok(before <= now);
  assert.ok(now <= store.conditions.nowMs());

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

  const { item } = await remote.views.create(
    text2sql,
    { title: 'Filed from the other machine', kind: 'risk', workType: 'change' },
    [],
    { session: 'session-mac', action: 'add' },
  );
  await remote.setStatus(item.id, 'done', {
    session: 'session-mac',
    action: 'done',
  });

  const events = store.sessionEvents('session-mac');
  assert.deepEqual(
    events.get(item.id)?.map((event) => event.action),
    ['add', 'done'],
  );
  assert.deepEqual(store.listIds([...events.keys()]), [store.get(item.id)]);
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
      serveBacklog(store, search, new StoredViews(store, search)),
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
  await using front = await new CuttingFront(origin, 'request').listen();
  const remote = new RemoteBacklog(front.origin);

  const items = await remote.list();

  assert.deepEqual(items, [created]);
  assert.equal(front.connections(), 2);
});

const connectErrorMessage = z.object({
  connectParams: z.object({ port: z.string() }),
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
    const refused: PromiseWithResolvers<void> = Promise.withResolvers();
    const onConnectError = (message: unknown) => {
      const { connectParams } = connectErrorMessage.parse(message);
      if (connectParams.port === String(port)) refused.resolve();
    };
    subscribe('undici:client:connectError', onConnectError);
    try {
      const creating = remote.views.create(
        text2sql,
        { title: 'Cache the schema', kind: 'feature', workType: 'business' },
        [],
      );
      // The first send is refused at once; the second goes 300 ms after it.
      await refused.promise;
      const search = titleSearch(store);
      await using _serving = await new HttpServer(
        serveBacklog(store, search, new StoredViews(store, search)),
      ).serve(new TcpEndpoint({ host: '127.0.0.1', port }));
      const created = await creating;

      assert.deepEqual(
        store.list().map((item) => item.id),
        [created.item.id],
      );
    } finally {
      unsubscribe('undici:client:connectError', onConnectError);
    }
  } finally {
    store.close();
  }
});

test('a write whose request reached the server is not sent again when its answer is lost', async () => {
  await using backlog = await servedBacklog();
  const { store, origin } = backlog;
  await using front = await new CuttingFront(origin, 'answer').listen();
  const remote = new RemoteBacklog(front.origin);

  const creating = remote.views.create(
    text2sql,
    { title: 'Cache the schema', kind: 'feature', workType: 'business' },
    [],
  );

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
  const events = store.sessionEvents('session-mac');
  assert.deepEqual(
    events.get(item.id)?.map((event) => event.action),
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
    assert.equal(until?.kind, 'until');
    assert.equal(until.met, null);
    const waitingMarks = store.conditions.markReady([item.id], []);

    store.conditions.remove(until.id);

    const conditions = store.conditions.list([item.id]);
    assert.deepEqual(waitingMarks, []);
    assert.deepEqual(conditions, []);
    assert.equal(
      new ConditionedItem(store.get(item.id), []).readiness,
      'ready',
    );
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

const parser = {
  name: 'parser',
  gitCommonDirectory: '/tmp/parser/.git',
};

test('an item view answers the item with its conditions evaluated from the stored checks in one POST, as the local views answer it', async () => {
  await using backlog = await servedBacklog();
  const { store, views, remote, posts } = backlog;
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
      { kind: 'until', text: 'a third consumer' },
      { kind: 'published', packageName: '@zukhruf/rpc', range: '^0.8.0' },
    ],
  );
  const sent = posts.length;

  const answer = await remote.views.item(item.id);

  assert.deepEqual(posts.slice(sent), ['/backlog/views/item']);
  assert.deepEqual(answer, views.item(item.id));
  assert.equal(answer.item.readiness, 'waiting');
  assert.deepEqual(
    answer.item.conditions.map((condition) => [
      condition.kind,
      condition.state,
    ]),
    [
      ['blocked-by', 'not-met'],
      ['until', 'not-met'],
      ['published', 'unknown'],
    ],
  );
  assert.deepEqual(
    answer.staleChecks,
    store.conditions
      .list([item.id])
      .filter((condition) => condition.kind === 'published'),
  );
  await assert.rejects(
    async () => await remote.views.item(item.id + 100),
    BacklogItemNotFoundError,
  );
});

test('a snapshot answers the items of filters, IDs, words, meaning or a session in one POST each, as the local views answer it', async () => {
  await using backlog = await servedBacklog();
  const { store, views, remote, posts } = backlog;
  const by: SessionWrite = { session: 'session-a', action: 'add' };
  const cache = store.create(
    text2sql,
    { title: 'Cache the schema', kind: 'feature', workType: 'business' },
    [{ kind: 'decision', question: 'Per connection or per pool?' }],
    by,
  );
  const plain = store.create(text2sql, {
    title: 'Cache the prompts',
    kind: 'debt',
    workType: 'internal',
  });
  const other = store.create(
    parser,
    { title: 'Cache the grammar', kind: 'feature', workType: 'internal' },
    [],
    by,
  );
  const queries: ItemQuery[] = [
    {
      scope: { kind: 'checkout', checkout: text2sql },
      select: { kind: 'filters' },
      filters: {},
    },
    {
      scope: { kind: 'repository', selector: 'parser' },
      select: { kind: 'filters' },
      filters: { kind: 'feature' },
    },
    {
      scope: { kind: 'all' },
      select: { kind: 'ids', ids: [other.id, cache.id] },
      filters: {},
    },
    {
      scope: { kind: 'all' },
      select: { kind: 'keywords', words: 'Cache the' },
      filters: {},
    },
    {
      scope: { kind: 'all' },
      select: { kind: 'similar', text: 'Cache the', limit: 2 },
      filters: {},
    },
    {
      scope: { kind: 'all' },
      select: { kind: 'session', session: 'session-a' },
      filters: {},
    },
  ];

  const answers = [];
  const answerPosts = [];
  const localAnswers = [];
  for (const query of queries) {
    const sent = posts.length;
    answers.push(await remote.views.snapshot(query));
    answerPosts.push(posts.slice(sent));
    localAnswers.push(await views.snapshot(query));
  }
  assert.deepEqual(
    answerPosts,
    queries.map(() => ['/backlog/views/snapshot']),
  );
  assert.deepEqual(answers, localAnswers);

  const [checkout, repository, ids, keywords, similar, session] = answers;
  assert.equal(checkout?.scope, 'resolved');
  assert.deepEqual(
    checkout.items.map((item) => [item.id, item.readiness]),
    [
      [plain.id, 'ready'],
      [cache.id, 'waiting'],
    ],
  );
  assert.deepEqual(
    checkout.items[1]?.conditions.map((condition) => condition.kind),
    ['decision'],
  );
  assert.equal(repository?.scope, 'resolved');
  assert.deepEqual(
    repository.items.map((item) => item.id),
    [other.id],
  );
  assert.equal(ids?.scope, 'resolved');
  assert.deepEqual(
    ids.items.map((item) => item.id).toSorted((a, b) => a - b),
    [cache.id, other.id],
  );
  assert.equal(keywords?.scope, 'resolved');
  assert.deepEqual(
    keywords.items.map((item) => item.id),
    [other.id, plain.id, cache.id],
  );
  assert.equal(similar?.scope, 'resolved');
  assert.equal(similar.select, 'similar');
  assert.equal(similar.items.length, 2);
  assert.equal(similar.warning?.code, 'AGENT_BACKLOG_SIMILAR_BY_WORDS_ONLY');
  assert.equal(session?.scope, 'resolved');
  assert.equal(session.select, 'session');
  assert.deepEqual(
    session.items.map((item) => [
      item.id,
      item.sessionEvents.map((event) => event.action),
    ]),
    [
      [other.id, ['add']],
      [cache.id, ['add']],
    ],
  );
});

test('a snapshot or a ready of a checkout that is not registered answers the checkout, and registers nothing', async () => {
  await using backlog = await servedBacklog();
  const { store, remote, posts } = backlog;
  const scope: ViewScope = { kind: 'checkout', checkout: parser };
  const sent = posts.length;

  const snapshot = await remote.views.snapshot({
    scope,
    select: { kind: 'filters' },
    filters: {},
  });
  const ready = await remote.views.ready(scope);

  assert.deepEqual(snapshot, { scope: 'unregistered', checkout: parser });
  assert.deepEqual(ready, { kind: 'unregistered', checkout: parser });
  assert.equal(posts.length - sent, 2);
  assert.deepEqual(store.listRepositories(), []);
});

test('a stale check is answered for the caller to run, and once saved the next snapshot shows it fresh', async () => {
  await using backlog = await servedBacklog();
  const { store, views, remote, posts } = backlog;
  const item = store.create(
    text2sql,
    { title: 'Adopt the parser', kind: 'feature', workType: 'internal' },
    [{ kind: 'published', packageName: '@zukhruf/rpc', range: '^0.8.0' }],
  );
  const query: ItemQuery = {
    scope: { kind: 'all' },
    select: { kind: 'ids', ids: [item.id] },
    filters: {},
  };
  const stale = await remote.views.snapshot(query);
  assert.equal(stale.scope, 'resolved');
  const [published] = stale.staleChecks;
  assert.ok(published);
  assert.equal(stale.items[0]?.readiness, 'unknown');
  const sent = posts.length;

  const saved = await remote.views.saveChecks([
    { condition: published, result: { state: 'met', detail: '0.8.603' } },
  ]);
  const fresh = await remote.views.snapshot(query);

  assert.deepEqual(posts.slice(sent), [
    '/backlog/views/saveChecks',
    '/backlog/views/snapshot',
  ]);
  assert.equal(fresh.scope, 'resolved');
  assert.deepEqual(saved, fresh.items);
  assert.deepEqual(fresh, await views.snapshot(query));
  assert.deepEqual(fresh.staleChecks, []);
  assert.equal(fresh.items[0]?.readiness, 'ready');
  assert.deepEqual(
    fresh.items[0].conditions.map((condition) =>
      condition.kind === 'published'
        ? [condition.state, condition.check?.detail]
        : [],
    ),
    [['met', '0.8.603']],
  );
});

test('a create answers the new item as the item view does, in one POST, with the repository of its clean condition resolved by the server', async () => {
  await using backlog = await servedBacklog();
  const { store, views, remote, posts } = backlog;
  const target = store.registerRepository(parser);
  const sent = posts.length;

  const created = await remote.views.create(
    text2sql,
    { title: 'Adopt the parser', kind: 'feature', workType: 'internal' },
    [
      { kind: 'until', text: 'a third consumer' },
      { kind: 'clean', repository: 'parser', glob: 'src/**' },
    ],
    { session: 'session-a', action: 'add' },
  );

  assert.deepEqual(posts.slice(sent), ['/backlog/views/create']);
  assert.deepEqual(created, views.item(created.item.id));
  assert.deepEqual(
    created.item.conditions.map((condition) =>
      condition.kind === 'clean'
        ? [condition.kind, condition.repositoryId, condition.glob]
        : [condition.kind],
    ),
    [['until'], ['clean', target.id, 'src/**']],
  );
  assert.deepEqual(
    created.staleChecks.map((condition) => condition.kind),
    ['clean'],
  );
  const events = store.sessionEvents('session-a');
  assert.deepEqual(
    events.get(created.item.id)?.map((event) => event.action),
    ['add'],
  );
});

test('a create whose clean condition names no repository is refused, and creates nothing', async () => {
  await using backlog = await servedBacklog();
  const { store, remote } = backlog;

  await assert.rejects(
    async () =>
      await remote.views.create(
        text2sql,
        { title: 'Adopt the parser', kind: 'feature', workType: 'internal' },
        [{ kind: 'clean', repository: 'nowhere', glob: 'src/**' }],
      ),
    RepositoryNotFoundError,
  );
  assert.deepEqual(store.list(), []);
});

test('adding conditions answers the item as the item view does, in one POST, with the IDs of the conditions it added', async () => {
  await using backlog = await servedBacklog();
  const { store, views, remote, posts } = backlog;
  const published: ConditionInput = {
    kind: 'published',
    packageName: '@zukhruf/rpc',
    range: '^0.8.0',
  };
  const item = store.create(
    text2sql,
    { title: 'Adopt the parser', kind: 'feature', workType: 'internal' },
    [published],
  );
  store.registerRepository(parser);
  const sent = posts.length;

  const { added, ...snapshot } = await remote.views.addConditions(
    item.id,
    [published, { kind: 'clean', repository: 'parser', glob: 'docs/**' }],
    { session: 'session-a', action: 'wait' },
  );

  assert.deepEqual(posts.slice(sent), ['/backlog/views/addConditions']);
  assert.deepEqual(snapshot, views.item(item.id));
  assert.deepEqual(
    added,
    store.conditions
      .list([item.id])
      .filter((condition) => condition.kind === 'clean')
      .map((condition) => condition.id),
  );
  const events = store.sessionEvents('session-a');
  assert.deepEqual(
    events.get(item.id)?.map((event) => event.action),
    ['wait'],
  );
});

test('adding conditions to an item that does not exist, or with a clean condition of no repository, is refused and adds nothing', async () => {
  await using backlog = await servedBacklog();
  const { store, remote } = backlog;
  const item = store.create(text2sql, {
    title: 'Adopt the parser',
    kind: 'feature',
    workType: 'internal',
  });

  await assert.rejects(
    async () =>
      await remote.views.addConditions(item.id + 100, [
        { kind: 'until', text: 'a third consumer' },
      ]),
    BacklogItemNotFoundError,
  );
  await assert.rejects(
    async () =>
      await remote.views.addConditions(item.id, [
        { kind: 'until', text: 'a third consumer' },
        { kind: 'clean', repository: 'nowhere', glob: 'docs/**' },
      ]),
    RepositoryNotFoundError,
  );
  assert.deepEqual(store.conditions.list([item.id]), []);
});

/**
 * Runs `ready` three times on a repository with a plain item and an item of
 * a never-checked published condition: without checks, with the checks it
 * asked for, and again. Answers what each call answered, by item title.
 */
async function readyRun(views: BacklogViews, store: BacklogRepository) {
  const plain = store.create(text2sql, {
    title: 'Plain',
    kind: 'feature',
    workType: 'internal',
  });
  store.create(
    text2sql,
    { title: 'Published', kind: 'feature', workType: 'internal' },
    [{ kind: 'published', packageName: '@zukhruf/rpc', range: '^0.8.0' }],
  );
  store.create(
    text2sql,
    { title: 'Unknown', kind: 'feature', workType: 'internal' },
    [{ kind: 'published', packageName: '@zukhruf/fs', range: '^9.0.0' }],
  );
  store.create(parser, {
    title: 'Other repository',
    kind: 'feature',
    workType: 'internal',
  });
  const scope: ViewScope = { kind: 'checkout', checkout: text2sql };
  const summary = (answer: ReadyAnswer) => {
    switch (answer.kind) {
      case 'unregistered':
        return answer;
      case 'checks-needed':
        return {
          kind: answer.kind,
          staleChecks: answer.staleChecks.map((condition) =>
            condition.kind === 'published' ? condition.packageName : '',
          ),
        };
      case 'marked':
        return {
          kind: answer.kind,
          items: answer.items.map((entry) =>
            entry.readiness === 'ready'
              ? [entry.title, entry.readiness, entry.newlyReady]
              : [entry.title, entry.readiness, entry.unknownConditions.length],
          ),
        };
    }
  };

  const asked = await views.ready(scope);
  assert.equal(asked.kind, 'checks-needed');
  const checks: RanCheck[] = asked.staleChecks.map((condition) => ({
    condition,
    result:
      condition.kind === 'published' && condition.packageName === '@zukhruf/fs'
        ? { state: 'unknown', detail: 'npm view failed' }
        : { state: 'met', detail: '0.8.603' },
  }));
  const marked = await views.ready(scope, checks);
  const again = await views.ready(scope);
  return {
    answers: [asked, marked, again].map(summary),
    plainMarked: store.conditions.markReady([plain.id], [plain.id]),
  };
}

test('ready answers the stale checks without marking, then with their results marks each newly ready item once, locally and over HTTP alike', async () => {
  await using backlog = await servedBacklog();
  await using folder = await new TemporaryFiles().directory('backlog-remote-');
  const localStore = new BacklogRepository(folder.path);
  try {
    const { store, remote, posts } = backlog;
    const sent = posts.length;

    const overHttp = await readyRun(remote.views, store);
    const local = await readyRun(
      new StoredViews(localStore, titleSearch(localStore)),
      localStore,
    );

    assert.deepEqual(posts.slice(sent), [
      '/backlog/views/ready',
      '/backlog/views/ready',
      '/backlog/views/ready',
    ]);
    assert.deepEqual(overHttp, local);
    assert.deepEqual(overHttp.answers, [
      { kind: 'checks-needed', staleChecks: ['@zukhruf/rpc', '@zukhruf/fs'] },
      {
        kind: 'marked',
        items: [
          ['Unknown', 'unknown', 1],
          ['Published', 'ready', true],
          ['Plain', 'ready', true],
        ],
      },
      {
        kind: 'marked',
        items: [
          ['Unknown', 'unknown', 1],
          ['Published', 'ready', false],
          ['Plain', 'ready', false],
        ],
      },
    ]);
    assert.deepEqual(overHttp.plainMarked, []);
  } finally {
    localStore.close();
  }
});

/** The ids of items that are filed in the store, one for each title. */
function filed(store: BacklogRepository, ...titles: string[]): number[] {
  return titles.map(
    (title) =>
      store.create(text2sql, { title, kind: 'defect', workType: 'unplanned' })
        .id,
  );
}

test('completing an item into itself, a missing item or an item that ended in it is refused over HTTP, and leaves the item and its link as they were', async () => {
  await using backlog = await servedBacklog();
  const { store, remote } = backlog;
  const [first = 0, second = 0, third = 0] = filed(store, 'a', 'b', 'c');
  await remote.complete(first, { kind: 'duplicate', itemId: second });
  await remote.complete(second, { kind: 'merged', itemId: third });
  const before = store.list();
  const by = 'session-mac';

  await assert.rejects(
    remote.complete(third, { kind: 'duplicate', itemId: third }, by),
    {
      constructor: CompletedIntoItselfError,
      message: `#${third} cannot be completed into itself.`,
    },
  );
  await assert.rejects(
    remote.complete(third, { kind: 'duplicate', itemId: 404 }, by),
    {
      constructor: BacklogItemNotFoundError,
      message: 'Backlog item #404 was not found.',
    },
  );
  await assert.rejects(
    remote.complete(404, { kind: 'duplicate', itemId: third }, by),
    BacklogItemNotFoundError,
  );
  await assert.rejects(
    remote.complete(second, { kind: 'duplicate', itemId: first }, by),
    {
      constructor: CompletedIntoCycleError,
      message: `#${second} cannot be completed into #${first}: #${first} was completed into #${second}.`,
      chain: [first, second],
    },
  );
  await assert.rejects(
    remote.complete(third, { kind: 'merged', itemId: first }, by),
    {
      constructor: CompletedIntoCycleError,
      message: `#${third} cannot be completed into #${first}: #${first} was completed into #${second}, #${second} into #${third}.`,
      chain: [first, second, third],
    },
  );

  assert.deepEqual(store.list(), before);
  assert.equal(store.get(third).status, 'open');
  assert.deepEqual(store.sessionEvents(by), new Map());
});

test('an item completed into another carries the kind, the ID and the title of the other in every read, locally and over HTTP', async () => {
  await using backlog = await servedBacklog();
  const { store, remote } = backlog;
  const [original = 0, ended = 0, plain = 0] = filed(
    store,
    'the original',
    'filed twice',
    'done alone',
  );
  const completedInto = {
    kind: 'duplicate',
    itemId: original,
    itemTitle: 'the original',
  };

  const completed = await remote.complete(
    ended,
    { kind: 'duplicate', itemId: original },
    'session-mac',
  );
  const alone = await remote.complete(plain, undefined, 'session-mac');
  const linksRead = async (backlogReader: Backlog) =>
    [
      await backlogReader.get(ended),
      ...(await backlogReader.items([ended])),
      ...(await backlogReader.listIds([ended])),
      ...(await backlogReader.list({ status: 'done' })),
    ].map((item) => [item.id, item.completedInto]);

  assert.equal(completed.status, 'done');
  assert.deepEqual(completed.completedInto, completedInto);
  assert.equal(alone.status, 'done');
  assert.equal('completedInto' in alone, false);
  const expected = [
    [ended, completedInto],
    [ended, completedInto],
    [ended, completedInto],
    [plain, undefined],
    [ended, completedInto],
  ];
  assert.deepEqual(await linksRead(store), expected);
  assert.deepEqual(await linksRead(remote), expected);
  assert.deepEqual(
    (await remote.views.item(ended)).item.completedInto,
    completedInto,
  );
  assert.deepEqual(
    [...store.sessionEvents('session-mac')].map(([id, events]) => [
      id,
      events.map((event) => event.action),
    ]),
    [
      [ended, ['done']],
      [plain, ['done']],
    ],
  );
});

test('a client reads an answer whose completedInto is null as an item that was completed into none', async () => {
  await using backlog = await servedBacklog();
  const { store } = backlog;
  const [plain = 0] = filed(store, 'done alone');
  const item = store.complete(plain);
  // No server sends null, so a listener answers in the place of one.
  await using serving = await new HttpServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.end(JSON.stringify({ result: { ...item, completedInto: null } }));
  }).serve(new TcpEndpoint());

  const read = await new RemoteBacklog(serving.origin).get(plain);

  assert.deepEqual(read, { ...item, completedInto: undefined });
});

test('a link given to a done item is written or replaced, keeps the completion time, gets the time of its own record, and records an update; the same link or none changes nothing', async () => {
  await using backlog = await servedBacklog();
  const { store, remote } = backlog;
  const [first = 0, second = 0, ended = 0] = filed(store, 'a', 'b', 'c');
  const by = 'session-mac';
  const done = await remote.complete(ended, undefined, by);
  const actions = () =>
    store
      .sessionEvents(by)
      .get(ended)
      ?.map((event) => event.action);
  // No answer carries the time of a link, so the test reads it from the file.
  using database = open(store.databasePath);
  const recordedAtMs = () =>
    database
      .prepare('SELECT recorded_at_ms FROM completed_into WHERE item_id = ?')
      .get(ended)?.['recorded_at_ms'];

  const written = await remote.complete(
    ended,
    { kind: 'duplicate', itemId: first },
    by,
  );
  // Two writes can share a millisecond, so the link gets a time long past.
  const longPastMs = 1;
  database
    .prepare('UPDATE completed_into SET recorded_at_ms = ? WHERE item_id = ?')
    .run(longPastMs, ended);
  const again = await remote.complete(
    ended,
    { kind: 'duplicate', itemId: first },
    by,
  );
  const withoutLink = await remote.complete(ended, undefined, by);
  const afterNoChange = actions();
  const timeAfterNoChange = recordedAtMs();
  const otherKind = await remote.complete(
    ended,
    { kind: 'merged', itemId: first },
    by,
  );
  const timeAfterReplace = recordedAtMs();
  const otherItem = await remote.complete(
    ended,
    { kind: 'merged', itemId: second },
    by,
  );

  const link = (kind: string, itemId: number, itemTitle: string) => ({
    ...done,
    completedInto: { kind, itemId, itemTitle },
  });
  assert.deepEqual(written, link('duplicate', first, 'a'));
  assert.deepEqual(again, written);
  assert.deepEqual(withoutLink, written);
  assert.deepEqual(afterNoChange, ['done', 'update']);
  assert.equal(timeAfterNoChange, longPastMs);
  assert.deepEqual(otherKind, link('merged', first, 'a'));
  assert.notEqual(timeAfterReplace, longPastMs);
  assert.deepEqual(otherItem, link('merged', second, 'b'));
  assert.deepEqual(actions(), ['done', 'update', 'update', 'update']);
});

test('a reopen deletes the link of the item, through reopen and through setStatus, and a second reopen records nothing', async () => {
  await using backlog = await servedBacklog();
  const { store, remote } = backlog;
  const [original = 0, ended = 0] = filed(store, 'a', 'b');
  const into = { kind: 'duplicate', itemId: original } as const;
  await remote.complete(ended, into);

  const reopened = await remote.reopen(ended, 'session-mac');
  await remote.reopen(ended, 'session-mac');
  const completedAgain = await remote.complete(ended);
  await remote.complete(ended, into);
  const byStatus = await remote.setStatus(ended, 'open', {
    session: 'session-old',
    action: 'reopen',
  });

  assert.deepEqual(
    [reopened, byStatus].map((item) => [
      item.status,
      item.completedAtMs,
      'completedInto' in item,
    ]),
    [
      ['open', null, false],
      ['open', null, false],
    ],
  );
  assert.equal('completedInto' in completedAgain, false);
  assert.deepEqual(
    ['session-mac', 'session-old'].map((session) =>
      store
        .sessionEvents(session)
        .get(ended)
        ?.map((event) => event.action),
    ),
    [['reopen'], ['reopen']],
  );
});

test('an item that others were completed into is not removed until they are gone, and one that others also wait on names its conditions first', async () => {
  await using backlog = await servedBacklog();
  const { store, remote } = backlog;
  const [original = 0, ended = 0, waiting = 0] = filed(store, 'a', 'b', 'c');
  await remote.complete(ended, { kind: 'merged', itemId: original });
  store.conditions.add(waiting, [
    { kind: 'blocked-by', blockingItemId: original },
  ]);

  await assert.rejects(remote.remove(original), BlockingItemRemovalError);
  await remote.remove(waiting);
  await assert.rejects(remote.remove(original), {
    constructor: CompletedIntoItemRemovalError,
    message: `#${original} cannot be deleted: #${ended} was completed into it.`,
    completedItemIds: [ended],
  });
  assert.equal(store.get(ended).completedInto?.itemId, original);
  await remote.remove(ended);
  await remote.remove(original);

  assert.deepEqual(store.list(), []);
  assert.equal(store.diagnose().foreignKeyViolationCount, 0);
});
