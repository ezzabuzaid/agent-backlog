import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { Copy, DerivedDatasetError, PipelineError } from '@eltjs/elt';
import { createClock } from '@sinonjs/fake-timers';
import { untilAborted } from '@zukhruf/async';
import { TemporaryFiles } from '@zukhruf/fs';
import { SQLITE_BUSY, open, sqliteResultCode } from '@zukhruf/sqlite-open';
import { APICallError } from 'ai';
import { MockEmbeddingModelV4 } from 'ai/test';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import {
  BacklogSearch,
  EMBEDDED_CHARACTERS,
  KEYWORD_BUDGET_MS,
  LOCK_LIMIT_MS,
  searchIndex,
} from './backlog-search.ts';
import { embeddingModel } from './embedding-model.ts';
import { SearchIndexBusyError } from './search-index-busy-error.ts';

const repository = {
  name: 'text2sql',
  gitCommonDirectory: '/tmp/text2sql/.git',
};

// A stand-in for the embedding model: the model server is the network, and a
// test takes no network. Its vector of a text says which concept the text holds,
// so a query and an item that share no word can still be near. A text with no
// concept, it refuses, so that row of the index fails.
function conceptModel() {
  const embed = (text: string): readonly number[] => {
    if (text === 'user is signed out unexpectedly') return [1, 0, 0];
    if (text.includes('token expiry')) return [1, 0, 0];
    if (text.includes('user table')) return [0.1, 0, 1];
    if (text.includes('docker')) return [0, 1, 0];
    throw new Error(`No concept for ${JSON.stringify(text)}`);
  };
  return new MockEmbeddingModelV4({
    provider: 'openrouter',
    modelId: 'perplexity/pplx-embed-v1-0.6b:perplexity',
    doEmbed: async ({ values }) => ({
      embeddings: values.map((text) => {
        const concept = embed(text);
        return Array.from({ length: 1024 }, (_, index) => concept[index] ?? 0);
      }),
      warnings: [],
    }),
  });
}

// The concept model behind a gate, as a remote model that is slow: a call
// waits until the test opens the gate, or rejects when its call is aborted.
// `called` settles at the first call, when a pass has reached the vectors,
// and `calls` counts them.
function gatedModel() {
  const model = conceptModel();
  const gate: PromiseWithResolvers<void> = Promise.withResolvers();
  const called: PromiseWithResolvers<void> = Promise.withResolvers();
  const answer = model.doEmbed;
  let calls = 0;
  model.doEmbed = async (options) => {
    calls += 1;
    called.resolve();
    const aborted = Promise.withResolvers<never>();
    options.abortSignal?.addEventListener('abort', () =>
      aborted.reject(options.abortSignal?.reason),
    );
    await Promise.race([gate.promise, aborted.promise]);
    return answer(options);
  };
  return {
    model,
    called: called.promise,
    calls: () => calls,
    open: () => gate.resolve(),
  };
}

test('an item added just before a search is found by it', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const added = backlog.create(repository, {
      title: 'pedestrian zebra-crossing lights',
      kind: 'feature',
      workType: 'business',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });

    assert.deepEqual(await search.keywords('zebra-crossing', {}), [added.id]);
  } finally {
    backlog.close();
  }
});

test('an index that an earlier elt wrote its copies into opens, and embeds no item again', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const added = backlog.create(repository, {
      title: 'token expiry logs the user out',
      kind: 'defect',
      workType: 'internal',
    });
    const model = conceptModel();
    const search = () =>
      new BacklogSearch({
        directory: folder.path,
        repository: backlog,
        model,
        clock: globalThis,
      });
    await search().similar('user is signed out unexpectedly', {}, 10);
    const embedded = model.doEmbedCalls.flatMap(({ values }) => values);
    {
      using index = open(join(folder.path, 'search.sqlite'));
      index.exec(`CREATE TABLE "_elt_copies" ("target" TEXT PRIMARY KEY, "files" TEXT NOT NULL) STRICT;
        INSERT INTO "_elt_copies" VALUES ('raw_items', '[]')`);
    }

    const found = await search().keywords('expiry', {});

    assert.deepEqual(found, [added.id]);
    assert.deepEqual(
      model.doEmbedCalls.flatMap(({ values }) => values),
      embedded,
    );
  } finally {
    backlog.close();
  }
});

test('an item added after a search is found by the next search', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const first = backlog.create(repository, {
      title: 'docker context hangs',
      kind: 'defect',
      workType: 'unplanned',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });
    assert.deepEqual(await search.keywords('docker', {}), [first.id]);

    const added = backlog.create(repository, {
      title: 'docker volume fills the disk',
      kind: 'defect',
      workType: 'unplanned',
    });

    assert.deepEqual(
      (await search.keywords('docker', {})).toSorted((a, b) => a - b),
      [first.id, added.id],
    );
  } finally {
    backlog.close();
  }
});

test('a keyword search with no write since the last pass reads the index and runs no pass', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  const clock = createClock();
  const slow = gatedModel();
  try {
    const added = backlog.create(repository, {
      title: 'docker context hangs',
      kind: 'defect',
      workType: 'unplanned',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: slow.model,
      clock,
    });
    const first = search.keywords('docker', {});
    await slow.called;
    await clock.tickAsync(KEYWORD_BUDGET_MS);
    assert.deepEqual(await first, [added.id]);

    // The item has no vector yet, so a pass would call the model again and
    // wait for its budget, which this clock never reaches.
    assert.deepEqual(await search.keywords('docker', {}), [added.id]);
    assert.equal(slow.calls(), 1);
  } finally {
    slow.open();
    backlog.close();
  }
});

test('a keyword search finds an item after a pass that stopped between the keyword index and the passages view', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const added = backlog.create(repository, {
      title: 'docker context hangs',
      kind: 'defect',
      workType: 'unplanned',
    });
    const model = conceptModel();
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model,
      clock: createClock(),
    });
    await search.keywords('docker', {});
    const { passages } = searchIndex({ directory: folder.path, model })
      .vectorizer.contract;
    {
      using index = open(join(folder.path, 'search.sqlite'));
      index.exec(`DROP VIEW "${passages}";
        DELETE FROM "_elt_derived_status" WHERE "dataset" = '${passages}'`);
    }

    assert.deepEqual(await search.keywords('docker', {}), [added.id]);
  } finally {
    backlog.close();
  }
});

test('a search keeps the repository and kind filters of the listing', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const alphaDefect = backlog.create(
      { name: 'alpha', gitCommonDirectory: '/tmp/alpha/.git' },
      { title: 'flaky docker build', kind: 'defect', workType: 'unplanned' },
    );
    const alphaDebt = backlog.create(
      { name: 'alpha', gitCommonDirectory: '/tmp/alpha/.git' },
      { title: 'slow docker build', kind: 'debt', workType: 'internal' },
    );
    const beta = backlog.create(
      { name: 'beta', gitCommonDirectory: '/tmp/beta/.git' },
      { title: 'docker build fails', kind: 'defect', workType: 'unplanned' },
    );
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });

    assert.deepEqual(
      (
        await search.keywords('docker', {
          repositoryId: alphaDefect.repositoryId,
        })
      ).sort((a, b) => a - b),
      [alphaDefect.id, alphaDebt.id].sort((a, b) => a - b),
    );
    assert.deepEqual(
      (await search.keywords('docker', { kind: 'defect' })).sort(
        (a, b) => a - b,
      ),
      [alphaDefect.id, beta.id].sort((a, b) => a - b),
    );
    assert.deepEqual(
      await search.keywords('docker', { workType: 'internal' }),
      [alphaDebt.id],
    );
  } finally {
    backlog.close();
  }
});

test('a search after done finds the item only among done items', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const item = backlog.create(repository, {
      title: 'rotate the signing key',
      kind: 'risk',
      workType: 'internal',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });
    assert.deepEqual(await search.keywords('signing', { status: 'open' }), [
      item.id,
    ]);

    backlog.setStatus(item.id, 'done');

    assert.deepEqual(await search.keywords('signing', { status: 'open' }), []);
    assert.deepEqual(await search.keywords('signing', { status: 'done' }), [
      item.id,
    ]);
  } finally {
    backlog.close();
  }
});

test('a removed item is no longer found', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const kept = backlog.create(repository, {
      title: 'quarantine the flaky reaper test',
      kind: 'defect',
      workType: 'unplanned',
    });
    const removed = backlog.create(repository, {
      title: 'flaky reaper on CI',
      kind: 'defect',
      workType: 'unplanned',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });
    assert.deepEqual(
      (await search.keywords('reaper', {})).sort((a, b) => a - b),
      [kept.id, removed.id],
    );

    backlog.remove(removed.id);

    // As the CLI lists them: the ids of the search, read as items.
    assert.deepEqual(
      backlog.items(await search.keywords('reaper', {})).map(({ id }) => id),
      [kept.id],
    );
  } finally {
    backlog.close();
  }
});

test('an edited title is found by its new words, not its old ones', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const item = backlog.create(repository, {
      title: 'migrate the lockfile',
      kind: 'debt',
      workType: 'internal',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });
    assert.deepEqual(await search.keywords('lockfile', {}), [item.id]);

    backlog.update(item.id, { title: 'migrate the workspace manifest' });

    assert.deepEqual(await search.keywords('lockfile', {}), []);
    assert.deepEqual(await search.keywords('manifest', {}), [item.id]);
  } finally {
    backlog.close();
  }
});

test('a search lists every item that holds the words, past ten', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const items = Array.from({ length: 12 }, (_, index) =>
      backlog.create(repository, {
        title: `docker suite ${index} leaks a container`,
        kind: 'defect',
        workType: 'unplanned',
      }),
    );
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });

    assert.deepEqual(
      (await search.keywords('docker', {})).sort((a, b) => a - b),
      items.map((item) => item.id),
    );
  } finally {
    backlog.close();
  }
});

// The items of the search tests that src/database/backlog-repository.test.ts
// held while the repository searched with FTS5; their assertions stay as
// they were.
function seedSearchItems(backlog: BacklogRepository) {
  backlog.create(repository, {
    title:
      'desktop-backend:typecheck is unreachable — @nx/dependency-checks errors',
    kind: 'defect',
    workType: 'unplanned',
  });
  backlog.create(repository, {
    title: 'stale session sign-out',
    description: 'AuthX userinfo 401 at restore',
    kind: 'defect',
    workType: 'unplanned',
  });
  backlog.create(repository, {
    title: 'stale token',
    description: 'a session that is "stale" by design',
    kind: 'risk',
    workType: 'internal',
  });
}

test('punctuation in a search term is literal, not FTS5 syntax', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    seedSearchItems(backlog);
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });
    // FTS5 read `dependency-checks` as `dependency` plus the negated column
    // filter `-checks` and failed with "no such column: checks".
    const titles = async (query: string) =>
      (await search.keywords(query, {})).map((id) => backlog.get(id).title);

    assert.deepEqual(await titles('dependency-checks'), [
      'desktop-backend:typecheck is unreachable — @nx/dependency-checks errors',
    ]);
    assert.equal((await titles('desktop-backend:typecheck')).length, 1);
    assert.equal((await titles('@nx/dependency-checks')).length, 1);
    // unicode61 indexes no quote characters, so a quoted word can only match
    // the bare word; the guarantee is that the quote leaves the query valid.
    assert.deepEqual((await titles('"stale"')).sort(), [
      'stale session sign-out',
      'stale token',
    ]);
  } finally {
    backlog.close();
  }
});

test('every word of a search must match, in any position', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    seedSearchItems(backlog);
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });
    const titles = (await search.keywords('stale session', {}))
      .map((id) => backlog.get(id).title)
      .sort();

    assert.deepEqual(titles, ['stale session sign-out', 'stale token']);
    assert.deepEqual(await search.keywords('userinfo token', {}), []);
  } finally {
    backlog.close();
  }
});

test('the operator words of FTS5 are plain words of a search', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    seedSearchItems(backlog);
    const negated = backlog.create(repository, {
      title: 'do not mark a stale lease as held',
      kind: 'defect',
      workType: 'unplanned',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });

    // OR would widen the search to every stale item, NOT would drop them.
    assert.deepEqual(await search.keywords('stale OR token', {}), []);
    assert.deepEqual(await search.keywords('NOT stale', {}), [negated.id]);
    // A prefix star and a start caret are punctuation, so they match the word.
    const stale = (await search.keywords('stale', {})).sort((a, b) => a - b);
    assert.equal(stale.length, 3);
    assert.deepEqual(
      (await search.keywords('stale*', {})).sort((a, b) => a - b),
      stale,
    );
    assert.deepEqual(
      (await search.keywords('^stale', {})).sort((a, b) => a - b),
      stale,
    );
  } finally {
    backlog.close();
  }
});

test('similar lists first an item of the same meaning that shares no word', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    backlog.create(repository, {
      title: 'docker build fails',
      kind: 'defect',
      workType: 'unplanned',
    });
    const expiry = backlog.create(repository, {
      title: 'session ends after token expiry',
      kind: 'defect',
      workType: 'unplanned',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });

    const found = await search.similar(
      'user is signed out unexpectedly',
      {},
      10,
    );

    assert.equal(found.ids[0], expiry.id);
  } finally {
    backlog.close();
  }
});

test('similar also ranks the items that hold a word of the text', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const docker = backlog.create(repository, {
      title: 'docker build fails',
      kind: 'defect',
      workType: 'unplanned',
    });
    const expiry = backlog.create(repository, {
      title: 'session ends after token expiry',
      kind: 'defect',
      workType: 'unplanned',
    });
    const table = backlog.create(repository, {
      title: 'rename the user table',
      kind: 'debt',
      workType: 'internal',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });

    const found = await search.similar(
      'user is signed out unexpectedly',
      {},
      10,
    );

    // Reciprocal rank fusion, k 60: the table item is second by meaning
    // and first by words, 1/62 + 1/61, above the expiry item's 1/61.
    assert.deepEqual(found, {
      found: 'by meaning and words',
      ids: [table.id, expiry.id, docker.id],
      warning: undefined,
    });
  } finally {
    backlog.close();
  }
});

test('similar lists at most the limit', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    for (const index of [1, 2, 3, 4, 5]) {
      backlog.create(repository, {
        title: `session ${index} ends after token expiry`,
        kind: 'defect',
        workType: 'unplanned',
      });
    }
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });

    const found = await search.similar(
      'user is signed out unexpectedly',
      {},
      3,
    );

    assert.equal(found.ids.length, 3);
  } finally {
    backlog.close();
  }
});

test('similar lists the items that hold a word, with a warning, when the model refuses', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    backlog.create(repository, {
      title: 'session ends after token expiry',
      kind: 'defect',
      workType: 'unplanned',
    });
    const table = backlog.create(repository, {
      title: 'rename the user table',
      kind: 'debt',
      workType: 'internal',
    });
    const model = conceptModel();
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model,
      clock: createClock(),
    });
    // The vectors of the items are made; then the model server starts to ask
    // for an API key, and answers each call with its 401 body.
    await search.keywords('user', {});
    model.doEmbed = async () => {
      throw new APICallError({
        message: 'Invalid API Key',
        url: 'http://127.0.0.1:8080/v1/embeddings',
        requestBodyValues: {},
        statusCode: 401,
        responseBody:
          '{"error":{"code":401,"message":"Invalid API Key","type":"authentication_error"}}',
        isRetryable: false,
      });
    };

    const found = await search.similar(
      'user is signed out unexpectedly',
      {},
      10,
    );

    assert.equal(found.found, 'by words');
    assert.deepEqual(found.ids, [table.id]);
    assert.equal(found.warning.code, 'AGENT_BACKLOG_SIMILAR_BY_WORDS_ONLY');
    assert.match(found.warning.message, /Invalid API Key/);
    // A keyword search does not need the model.
    assert.deepEqual(await search.keywords('user', {}), [table.id]);
  } finally {
    backlog.close();
  }
});

test('similar lists the items that hold a word when the model stays out of reach', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const table = backlog.create(repository, {
      title: 'rename the user table',
      kind: 'debt',
      workType: 'internal',
    });
    const model = conceptModel();
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model,
      clock: createClock(),
    });
    await search.keywords('user', {});
    // The network is down: the AI SDK gives a failed fetch as a retryable
    // APICallError, retries it twice, and then gives a RetryError.
    model.doEmbed = async () => {
      throw new APICallError({
        message: 'Cannot connect to API: fetch failed',
        url: 'http://127.0.0.1:8080/v1/embeddings',
        requestBodyValues: {},
        isRetryable: true,
      });
    };

    const found = await search.similar(
      'user is signed out unexpectedly',
      {},
      10,
    );

    assert.deepEqual(
      { found: found.found, ids: found.ids },
      { found: 'by words', ids: [table.id] },
    );
  } finally {
    backlog.close();
  }
});

test('similar lists the items that hold a word when the answer of the model is not JSON', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const table = backlog.create(repository, {
      title: 'rename the user table',
      kind: 'debt',
      workType: 'internal',
    });
    const model = conceptModel();
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model,
      clock: createClock(),
    });
    await search.keywords('user', {});
    model.doEmbed = async () => {
      throw new APICallError({
        message: 'Invalid JSON response',
        url: 'http://127.0.0.1:8080/v1/embeddings',
        requestBodyValues: {},
        statusCode: 200,
        responseBody: '<html>Bad gateway</html>',
      });
    };

    const found = await search.similar(
      'user is signed out unexpectedly',
      {},
      10,
    );

    assert.equal(found.found, 'by words');
    assert.deepEqual(found.ids, [table.id]);
    assert.match(found.warning.message, /Invalid JSON response/);
  } finally {
    backlog.close();
  }
});

test('two searches at once both run and both see an item added before them', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const item = backlog.create(repository, {
      title: 'docker context hangs',
      kind: 'defect',
      workType: 'unplanned',
    });
    // Two sessions: each opens its own search over the same folder.
    const first = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });
    const second = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });

    const found = await Promise.all([
      first.keywords('docker', {}),
      second.keywords('docker', {}),
    ]);

    assert.deepEqual(found, [[item.id], [item.id]]);
  } finally {
    backlog.close();
  }
});

test('with no OpenRouter key, a keyword search still finds the item', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const item = backlog.create(repository, {
      title: 'rename the user table',
      kind: 'debt',
      workType: 'internal',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: embeddingModel(undefined),
      clock: globalThis,
    });

    assert.deepEqual(await search.keywords('user', {}), [item.id]);
    // No item has a vector, so there is no meaning half: the answer is by
    // words, and the warning says so.
    const found = await search.similar('user', {}, 10);
    assert.deepEqual(
      { found: found.found, ids: found.ids, code: found.warning?.code },
      {
        found: 'by words',
        ids: [item.id],
        code: 'AGENT_BACKLOG_SIMILAR_BY_WORDS_ONLY',
      },
    );
  } finally {
    backlog.close();
  }
});

test('a keyword search returns at its budget while the model hangs, and finds an item just added', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  const clock = createClock();
  const slow = gatedModel();
  try {
    const added = backlog.create(repository, {
      title: 'docker context hangs',
      kind: 'defect',
      workType: 'unplanned',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: slow.model,
      clock,
    });

    const found = search.keywords('docker', {});
    await slow.called;
    await clock.tickAsync(KEYWORD_BUDGET_MS);

    assert.deepEqual(await found, [added.id]);
    // The stopped pass gave the lock back, and the next pass makes the
    // vectors that it left.
    slow.open();
    assert.deepEqual(
      await search.similar('user is signed out unexpectedly', {}, 10),
      { found: 'by meaning and words', ids: [added.id], warning: undefined },
    );
  } finally {
    slow.open();
    backlog.close();
  }
});

test('a keyword search returns at its budget while another session embeds, and finds the item that session copied', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  const clock = createClock();
  const slow = gatedModel();
  try {
    const added = backlog.create(repository, {
      title: 'docker context hangs',
      kind: 'defect',
      workType: 'unplanned',
    });
    // The other session's search holds the lock while its model hangs.
    const other = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: slow.model,
      clock: globalThis,
    }).similar('user is signed out unexpectedly', {}, 10);
    await slow.called;
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock,
    });

    const found = search.keywords('docker', {});
    await clock.tickAsync(KEYWORD_BUDGET_MS);

    assert.deepEqual(await found, [added.id]);
    slow.open();
    await other;
  } finally {
    slow.open();
    backlog.close();
  }
});

test('a keyword search never lists an index that misses a write: it waits up to the lock limit, then fails', async (t) => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  const clock = createClock();
  const slow = gatedModel();
  try {
    backlog.create(repository, {
      title: 'docker context hangs',
      kind: 'defect',
      workType: 'unplanned',
    });
    const other = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: slow.model,
      clock: globalThis,
    }).similar('user is signed out unexpectedly', {}, 10);
    await slow.called;
    // Written after the other session's pass copied the backlog.
    backlog.create(repository, {
      title: 'docker volume fills the disk',
      kind: 'defect',
      workType: 'unplanned',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock,
    });

    const found = search.keywords('docker', {});
    let settled = false;
    const settle = () => {
      settled = true;
    };
    void found.then(settle, settle);
    // The end of a budget or of the limit settles the search by promise work
    // alone, and tickAsync lets that work finish after each timer.
    await clock.tickAsync(LOCK_LIMIT_MS - 1);
    assert.equal(settled, false);
    await clock.tickAsync(1);

    await assert.rejects(untilAborted(found, t.signal), {
      name: 'SearchIndexBusyError',
    });
    slow.open();
    await other;
  } finally {
    slow.open();
    backlog.close();
  }
});

test('similar fails after the lock limit while another session holds the index', async (t) => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  const clock = createClock();
  const slow = gatedModel();
  try {
    backlog.create(repository, {
      title: 'session ends after token expiry',
      kind: 'defect',
      workType: 'unplanned',
    });
    const other = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: slow.model,
      clock: globalThis,
    }).similar('user is signed out unexpectedly', {}, 10);
    await slow.called;
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock,
    });

    const found = search.similar('user is signed out unexpectedly', {}, 10);
    let settled = false;
    const settle = () => {
      settled = true;
    };
    void found.then(settle, settle);
    // The end of the limit settles the search by promise work alone, and
    // tickAsync lets that work finish after each timer.
    await clock.tickAsync(LOCK_LIMIT_MS - 1);
    assert.equal(settled, false);
    await clock.tickAsync(1);

    await assert.rejects(untilAborted(found, t.signal), {
      name: 'SearchIndexBusyError',
      message:
        /Another agent-backlog pass held the search index .* for over 120 s/,
    });
    slow.open();
    await other;
  } finally {
    slow.open();
    backlog.close();
  }
});

test('a locked file is the busy error under a derived dataset, and not under a failed copy, where it can be the backlog', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const path = join(folder.path, 'search.sqlite');
  using holder = open(path);
  holder.exec('BEGIN IMMEDIATE');
  using writer = open(path, { timeout: 0 });
  // elt tries a locked dataset five times, 30 s each, before `similar` gets
  // this error, so the test makes it: the vectorizer over its failed member.
  let locked: unknown;
  try {
    writer.exec('BEGIN IMMEDIATE');
  } catch (error) {
    locked = error;
  }
  // The vectorizer is the only derived dataset of the pipeline, so elt finds no
  // datasets that read each other.
  const circle = undefined;
  const failure = new DerivedDatasetError(
    'backlog',
    new DerivedDatasetError('backlog_vectors', locked, circle),
    circle,
  );

  const { items } = searchIndex({
    directory: folder.path,
    model: conceptModel(),
  });
  const failedCopy = new PipelineError([
    {
      copy: new Copy({ name: 'items' }, items),
      count: 0,
      deleted: 0,
      failures: [{ partition: null, error: locked, failureType: 'system' }],
      cancelled: false,
    },
  ]);

  const busy = SearchIndexBusyError.from(failure);
  const notBusy = SearchIndexBusyError.from(failedCopy);

  assert.equal(sqliteResultCode(locked)?.code, SQLITE_BUSY);
  assert.equal(busy?.name, 'SearchIndexBusyError');
  assert.equal(busy.cause, failure);
  assert.equal(failedCopy.cause, locked);
  assert.equal(notBusy, undefined);
});

test('a keyword search fails as busy, with the SQLite error as its cause, while another connection keeps the search file to itself', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    backlog.create(repository, {
      title: 'docker context hangs',
      kind: 'defect',
      workType: 'unplanned',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });
    await search.keywords('docker', {});
    using holder = open(join(folder.path, 'search.sqlite'));
    // In WAL mode a plain write lock lets a read pass; this one refuses it.
    holder.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE');

    await assert.rejects(search.keywords('docker', {}), (error) => {
      assert.ok(Error.isError(error));
      assert.equal(error.name, 'SearchIndexBusyError');
      assert.equal(sqliteResultCode(error.cause)?.code, SQLITE_BUSY);
      return true;
    });
  } finally {
    backlog.close();
  }
});

test('similar waits for its own pass past the lock limit', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  const clock = createClock();
  const slow = gatedModel();
  try {
    const expiry = backlog.create(repository, {
      title: 'session ends after token expiry',
      kind: 'defect',
      workType: 'unplanned',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: slow.model,
      clock,
    });

    const found = search.similar('user is signed out unexpectedly', {}, 10);
    await slow.called;
    await clock.tickAsync(LOCK_LIMIT_MS);
    slow.open();

    assert.deepEqual(await found, {
      found: 'by meaning and words',
      ids: [expiry.id],
      warning: undefined,
    });
  } finally {
    slow.open();
    backlog.close();
  }
});

test('similar is by meaning and words, and says how many items it found by words only, while an item has no vector', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const expiry = backlog.create(repository, {
      title: 'session ends after token expiry',
      kind: 'defect',
      workType: 'unplanned',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: createClock(),
    });
    await search.keywords('session', {});
    // The model refuses this text, so its item has no vector.
    const unembedded = backlog.create(repository, {
      title: 'the user cannot sign in with a passkey',
      kind: 'defect',
      workType: 'unplanned',
    });

    const found = await search.similar(
      'user is signed out unexpectedly',
      {},
      10,
    );

    // Reciprocal rank fusion, k 60: the expiry item is first by meaning and
    // the item without a vector first by words, 1/61 each.
    assert.deepEqual(
      {
        found: found.found,
        ids: found.ids,
        code: found.warning?.code,
        message: found.warning?.message,
      },
      {
        found: 'by meaning and words',
        ids: [expiry.id, unembedded.id],
        code: 'AGENT_BACKLOG_SIMILAR_MISSING_VECTORS',
        message:
          '1 items have no vector yet, so they were found by words only.',
      },
    );
  } finally {
    backlog.close();
  }
});

test('a search of an empty backlog lists nothing', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: conceptModel(),
      clock: globalThis,
    });

    assert.deepEqual(await search.keywords('docker', {}), []);
    assert.deepEqual(await search.similar('docker', {}, 10), {
      found: 'by meaning and words',
      ids: [],
      warning: undefined,
    });
  } finally {
    backlog.close();
  }
});

// A stand-in for the embedding model that keeps every text it is sent.
function recordingModel() {
  const sent: string[] = [];
  const model = new MockEmbeddingModelV4({
    provider: 'openrouter',
    modelId: 'perplexity/pplx-embed-v1-0.6b:perplexity',
    doEmbed: async ({ values }) => {
      sent.push(...values);
      return {
        embeddings: values.map(() =>
          Array.from({ length: 1024 }, (_, index) => (index === 0 ? 1 : 0)),
        ),
        warnings: [],
      };
    },
  });
  return { model, sent };
}

test('similar embeds the start of a long item, up to the cap, and the whole query', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    backlog.create(repository, {
      title: 'docker build fails',
      description: 'the layer cache misses again. '.repeat(400),
      kind: 'defect',
      workType: 'unplanned',
    });
    const { model, sent } = recordingModel();
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model,
      clock: globalThis,
    });
    const query = 'docker layer cache keeps missing. '.repeat(200);

    await search.similar(query, {}, 10);

    const item = sent.find((text) => text.includes('docker build fails')) ?? '';
    assert.equal(item.length, EMBEDDED_CHARACTERS);
    assert.ok(item.startsWith('docker build fails'));
    assert.ok(sent.some((text) => text.endsWith(query)));
  } finally {
    backlog.close();
  }
});

test('similar cuts a long item between graphemes, never inside one', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const backlog = new BacklogRepository(folder.path);
  try {
    const family = '👩‍👩‍👧';
    backlog.create(repository, {
      title: 'docker build fails',
      description: family.repeat(4_000),
      kind: 'defect',
      workType: 'unplanned',
    });
    const { model, sent } = recordingModel();
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model,
      clock: globalThis,
    });

    await search.similar('docker', {}, 10);

    const item = sent.find((text) => text.includes('docker build fails')) ?? '';
    assert.equal(
      [...new Intl.Segmenter().segment(item)].length,
      EMBEDDED_CHARACTERS,
    );
    assert.ok(item.endsWith(family));
  } finally {
    backlog.close();
  }
});
