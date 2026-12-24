import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';
import { Msw } from '@zukhruf/testing/msw';
import { HttpResponse, http } from 'msw';

import { BacklogRepository } from '@agent-backlog/backlog-store';

import { BacklogSearch } from './backlog-search.ts';
import { embeddingModel } from './embedding-model.ts';

const repository = {
  name: 'text2sql',
  gitCommonDirectory: '/tmp/text2sql/.git',
};

const SERVER = 'http://127.0.0.1:8080/v1';

// llama.cpp's /v1/embeddings: one vector of 1024 values for each input, in
// the OpenAI shape. An input that holds `tooLong` is over the context, and the
// server refuses the whole request with its 400 body, alone or in a batch.
function llamaCppEmbeddings(tooLong?: string) {
  return http.post<never, { input: string[]; model: string }>(
    `${SERVER}/embeddings`,
    async ({ request }) => {
      const body = await request.json();
      if (
        tooLong !== undefined &&
        body.input.some((text) => text.includes(tooLong))
      ) {
        return HttpResponse.json(
          {
            error: {
              code: 400,
              message:
                'request (40960 tokens) exceeds the available context size (32768 tokens), try increasing it',
              type: 'exceed_context_size_error',
            },
          },
          { status: 400 },
        );
      }
      return HttpResponse.json({
        object: 'list',
        data: body.input.map((_, index) => ({
          object: 'embedding',
          index,
          embedding: Array.from({ length: 1024 }, (_, at) =>
            at === 0 ? 1 : 0,
          ),
        })),
        model: body.model,
        usage: { prompt_tokens: 41, total_tokens: 41 },
      });
    },
  );
}

test('the index asks the server for Qwen3-Embedding-0.6B, and the stored vectors name it', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  await using server = new Msw().intercept(llamaCppEmbeddings());
  const backlog = new BacklogRepository(folder.path);
  try {
    const item = backlog.create(repository, {
      title: 'session ends after token expiry',
      kind: 'defect',
      workType: 'unplanned',
    });
    const search = new BacklogSearch({
      directory: folder.path,
      repository: backlog,
      model: embeddingModel(SERVER),
      clock: globalThis,
    });

    const found = await search.similar(
      'user is signed out unexpectedly',
      {},
      10,
    );

    assert.deepEqual(found, {
      found: 'by meaning and words',
      ids: [item.id],
      warning: undefined,
    });
    const requests = await Promise.all(
      server.requests.map(async (request) => {
        const body: unknown = JSON.parse(await request.text());
        assert.ok(body instanceof Object);
        assert.ok('model' in body);
        return { url: request.url, model: body.model };
      }),
    );
    // One call embeds the item in the pass, one embeds the query.
    assert.deepEqual(requests, [
      {
        url: `${SERVER}/embeddings`,
        model: 'Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0',
      },
      {
        url: `${SERVER}/embeddings`,
        model: 'Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0',
      },
    ]);
    using database = open(join(folder.path, 'search.sqlite'), {
      readOnly: true,
    });
    assert.deepEqual(
      database
        .prepare('SELECT DISTINCT model FROM backlog_passage_vectors')
        .all()
        .map((row) => row.model),
      [
        'llama.cpp.embedding/Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0 (1024 dimensions)',
      ],
    );
  } finally {
    backlog.close();
  }
});

test('one item longer than the context of the server fails alone, and its neighbours get vectors', async () => {
  await using folder = await new TemporaryFiles().directory('backlog-search-');
  const tooLong = 'y'.repeat(200);
  await using _server = new Msw().intercept(llamaCppEmbeddings(tooLong));
  const backlog = new BacklogRepository(folder.path);
  try {
    for (const description of [
      'first neighbour',
      tooLong,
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
      model: embeddingModel(SERVER),
      clock: globalThis,
    });

    await search.similar('parser', {}, 10);

    using database = open(join(folder.path, 'search.sqlite'), {
      readOnly: true,
    });
    assert.deepEqual(
      database
        .prepare(
          `SELECT instr(t.text, ?) > 0 AS long, v.status, v.error
           FROM backlog_embeddings AS v
           JOIN backlog_passage_texts AS t ON t.id = v.id
           ORDER BY v.id`,
        )
        .all(tooLong)
        .map((row) => [row.long, row.status, row.error]),
      [
        [0, 'computed', null],
        [
          1,
          'failed',
          'request (40960 tokens) exceeds the available context size (32768 tokens), try increasing it',
        ],
        [0, 'computed', null],
      ],
    );
  } finally {
    backlog.close();
  }
});

test('with no server, a pass sends no request and a keyword search finds the item', async () => {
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
