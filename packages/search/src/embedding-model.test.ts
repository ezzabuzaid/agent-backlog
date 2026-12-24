import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';
import { Msw } from '@zukhruf/testing/msw';
import { MockEmbeddingModelV4 } from 'ai/test';
import { HttpResponse, http } from 'msw';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { BacklogSearch } from './backlog-search.ts';
import { embeddingModel } from './embedding-model.ts';

const repository = {
  name: 'text2sql',
  gitCommonDirectory: '/tmp/text2sql/.git',
};

const KEY = 'sk-test-not-real';
const STORED_MODEL =
  'openrouter/perplexity/pplx-embed-v1-0.6b:perplexity (1024 dimensions)';

function embed(text: string) {
  const signOut = /token expiry|signed out/.test(text);
  return Array.from({ length: 1024 }, (_, at) =>
    at === (signOut ? 0 : 1) ? 1 : 0,
  );
}

// OpenRouter's /embeddings, with every body it is sent: one vector for each
// input. A request with an input that holds `refused` gets a 400 whole, alone
// or in a batch.
function openRouter(refused?: string) {
  const bodies: { input: string[]; model: string }[] = [];
  const handler = http.post<never, { input: string[]; model: string }>(
    'https://openrouter.ai/api/v1/embeddings',
    async ({ request }) => {
      const body = await request.json();
      bodies.push(body);
      if (
        refused !== undefined &&
        body.input.some((text) => text.includes(refused))
      ) {
        return HttpResponse.json(
          { error: { code: 400, message: 'The input is refused' } },
          { status: 400 },
        );
      }
      return HttpResponse.json({
        object: 'list',
        data: body.input.map((text, index) => ({
          object: 'embedding',
          index,
          embedding: embed(text),
        })),
        model: body.model,
        usage: { prompt_tokens: 41, total_tokens: 41 },
      });
    },
  );
  return { handler, bodies };
}

function storedModels(directory: string) {
  using database = open(join(directory, 'search.sqlite'), { readOnly: true });
  return database
    .prepare('SELECT DISTINCT model FROM backlog_passage_vectors')
    .all()
    .map((row) => row.model);
}

test('similar finds an item that shares no word with the text, and each request goes to one host with zero data retention', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const { handler, bodies } = openRouter();
  await using server = new Msw().intercept(handler);
  const backlog = new BacklogRepository(folder.path);
  try {
    const expiry = backlog.create(repository, {
      title: 'session ends after token expiry',
      kind: 'defect',
      workType: 'unplanned',
    });
    const other = backlog.create(repository, {
      title: 'docker context hangs',
      kind: 'defect',
      workType: 'unplanned',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: embeddingModel(KEY),
      clock: globalThis,
    });

    const found = await search.similar(
      'user is signed out unexpectedly',
      {},
      10,
    );

    assert.deepEqual(found, {
      found: 'by meaning and words',
      ids: [expiry.id, other.id],
      warning: undefined,
    });
    // The items can share a request; the text always has its own.
    assert.deepEqual(
      bodies.flatMap(({ input }) => input),
      [
        'session ends after token expiry',
        'docker context hangs',
        'user is signed out unexpectedly',
      ],
    );
    assert.deepEqual(
      bodies.map(({ input: _input, ...routing }) => routing),
      bodies.map(() => ({
        model: 'perplexity/pplx-embed-v1-0.6b',
        provider: { only: ['perplexity'], zdr: true },
      })),
    );
    assert.deepEqual(
      server.requests.map((request) => request.headers.get('authorization')),
      bodies.map(() => `Bearer ${KEY}`),
    );
    assert.deepEqual(storedModels(folder.path), [STORED_MODEL]);
  } finally {
    backlog.close();
  }
});

test('64 items go out in requests that each hold at most 32,000 bytes of text', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const { handler, bodies } = openRouter();
  await using _server = new Msw().intercept(handler);
  const backlog = new BacklogRepository(folder.path);
  try {
    // Two bytes a character, so a limit counted in characters would fail, and
    // six items pass the limit.
    const description = 'é'.repeat(3_000);
    for (let index = 0; index < 64; index += 1) {
      backlog.create(repository, {
        title: `docker ${index}`,
        description,
        kind: 'defect',
        workType: 'unplanned',
      });
    }
    const search = (key: string | undefined) =>
      new BacklogSearch({
        directory: folder.path,
        repository: backlog,
        model: embeddingModel(key),
        clock: globalThis,
      });
    // A pass with no key leaves every vector due, so the next one embeds all
    // 64 in one batch, as the first pass with a new model does.
    await search(undefined).keywords('docker', {});

    const found = await search(KEY).similar('docker', {}, 10);

    assert.equal(found.warning, undefined);
    const batches = bodies
      .map((body) => body.input)
      .filter((input) => !input.includes('docker'));
    assert.equal(batches.flat().length, 64);
    assert.equal(new Set(batches.flat()).size, 64);
    assert.ok(batches.length < 64, `${batches.length} requests`);
    const bytes = batches.map((input) => Buffer.byteLength(input.join('')));
    assert.ok(
      bytes.every((size) => size <= 32_000),
      `requests of ${bytes.join(', ')} bytes`,
    );
  } finally {
    backlog.close();
  }
});

test('one item that the host refuses with a 400 fails alone, and its neighbours get vectors', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const refused = 'y'.repeat(200);
  await using _server = new Msw().intercept(openRouter(refused).handler);
  const backlog = new BacklogRepository(folder.path);
  try {
    for (const description of [
      'first neighbour',
      refused,
      'second neighbour',
    ]) {
      backlog.create(repository, {
        title: 'parser drops a field',
        description,
        kind: 'defect',
        workType: 'unplanned',
      });
    }
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: embeddingModel(KEY),
      clock: globalThis,
    });

    await search.similar('parser', {}, 10);

    using database = open(join(folder.path, 'search.sqlite'), {
      readOnly: true,
    });
    assert.deepEqual(
      database
        .prepare(
          `SELECT instr(t.text, ?) > 0 AS refused, v.status, v.error
           FROM backlog_embeddings AS v
           JOIN backlog_passage_texts AS t ON t.id = v.id
           ORDER BY v.id`,
        )
        .all(refused)
        .map((row) => [row.refused, row.status, row.error]),
      [
        [0, 'computed', null],
        [1, 'failed', 'The input is refused'],
        [0, 'computed', null],
      ],
    );
  } finally {
    backlog.close();
  }
});

test('an index of another model is embedded again, and no vector of the old model stays in it', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const { handler, bodies } = openRouter('zebra');
  await using _server = new Msw().intercept(handler);
  const backlog = new BacklogRepository(folder.path);
  try {
    const [expiry] = [
      'session ends after token expiry',
      'zebra crossing timeout',
    ].map((title) =>
      backlog.create(repository, {
        title,
        kind: 'defect',
        workType: 'unplanned',
      }),
    );
    const before = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: new MockEmbeddingModelV4({
        provider: 'llama.cpp.embedding',
        modelId: 'Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0',
        doEmbed: async ({ values }) => ({
          embeddings: values.map(embed),
          warnings: [],
        }),
      }),
      clock: globalThis,
    });
    assert.equal((await before.similar('docker', {}, 10)).warning, undefined);
    assert.deepEqual(storedModels(folder.path), [
      'llama.cpp.embedding/Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0 (1024 dimensions)',
    ]);
    const after = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: embeddingModel(KEY),
      clock: globalThis,
    });

    const found = await after.similar('signed out', {}, 10);

    assert.ok(
      bodies.some(({ input }) =>
        input.includes('session ends after token expiry'),
      ),
    );
    // The new model refuses the zebra item, so its old vector would show here.
    assert.deepEqual(
      { ids: found.ids, code: found.warning?.code },
      { ids: [expiry?.id], code: 'AGENT_BACKLOG_SIMILAR_MISSING_VECTORS' },
    );
    assert.deepEqual(storedModels(folder.path), [STORED_MODEL]);
  } finally {
    backlog.close();
  }
});

test('with no key, a pass sends no request and a keyword search finds the item', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  // No handler: the interception fails any request and records it.
  await using server = new Msw().intercept();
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
    await search.similar('user', {}, 10);
    assert.deepEqual(server.requests, []);
  } finally {
    backlog.close();
  }
});

test('a run with no key keeps the vectors that a run with the key stored', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const { handler, bodies } = openRouter();
  await using _server = new Msw().intercept(handler);
  const backlog = new BacklogRepository(folder.path);
  try {
    const search = (key: string | undefined) =>
      new BacklogSearch({
        directory: folder.path,
        repository: backlog,
        model: embeddingModel(key),
        clock: globalThis,
      });
    const add = (title: string) =>
      backlog.create(repository, {
        title,
        kind: 'defect',
        workType: 'unplanned',
      });
    add('docker context hangs');
    await search(KEY).similar('docker', {}, 10);
    const sent = bodies.length;
    add('docker volume fills the disk');

    await search(undefined).keywords('docker', {});

    assert.deepEqual(storedModels(folder.path), [STORED_MODEL]);
    assert.equal(bodies.length, sent);
  } finally {
    backlog.close();
  }
});
