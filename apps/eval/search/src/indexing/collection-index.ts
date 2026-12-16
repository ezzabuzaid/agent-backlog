import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Connection, Copy, IterableSource, Pipeline } from '@eltjs/elt';
import { SQLiteSyncHistory, warehouse } from '@eltjs/elt-sqlite';
import type { ChunkingOptions } from '@eltjs/vectorizer/sqlite';
import { getHFHubCachePath } from '@huggingface/hub';
import { Tokenizer } from '@huggingface/tokenizers';
import { SemaphoreSlim } from '@zukhruf/async';
import type { Topics } from '@zukhruf/evals/ranking';
import { HfFileSystem } from '@zukhruf/fs/hugging-face';
import { embeddingCacheMiddleware } from '@zukhruf/model-middleware';
import { SqliteModelCacheStore } from '@zukhruf/model-middleware/sqlite';
import { open } from '@zukhruf/sqlite-open';
import { wrapEmbeddingModel } from 'ai';

import { embeddingModel } from '../search/embedding-model.ts';
import { searchIndex } from '../search/search-index.ts';

const CACHE_FOLDER = fileURLToPath(
  new URL('../../output/cache/', import.meta.url),
);

// Every vector the embedding model gave, by its text, so an index of another
// snapshot of the same documents calls the model for none; and every score the
// reranker gave, by its query and document, so a re-run reads the first
// answer: a hosted reranker's scores drift between identical calls (#8124).
// apps/eval/dataset/src/synthetic-queries.ts keeps its generations in its own
// copy of this file, with this table and store (strike 2, #8247: a change of
// the table or store is made in both, and the commit names both files).
const CACHE = join(CACHE_FOLDER, 'model-cache.sqlite');
const CACHE_TABLE = 'model_cache';

// One search index file for each snapshot of a collection, chunking and
// tokenizer of its keyword index, as Pyserini names an index
// <corpus>.<representation>: two of them in one file would make elt build it
// again at each switch.
const INDEXES = join(CACHE_FOLDER, 'elt');

/**
 * Indexes a test collection as agent-backlog's CLI indexes the backlog: an
 * elt pipeline copies the documents into the snapshot's file, and the
 * CLI's vectorizer keeps one passage, its vector and its keywords for each,
 * or with `chunking` one for each window of the embedder's tokens, whose
 * source is its document. The retrievers read the file until the scope ends.
 * The snapshot of the collection's files names the file.
 */
export async function indexCollection(
  collection: Topics<unknown>,
  scope: AsyncDisposableStack,
  snapshot: string,
  options?: {
    readonly chunking?: {
      readonly maxTokens: number;
      readonly overlapTokens: number;
    };
    readonly tokenize?: string;
  },
) {
  await mkdir(INDEXES, { recursive: true });
  const cache = open(CACHE, { timeout: 10_000 });
  scope.defer(() => cache.close());
  SqliteModelCacheStore.declaration(CACHE_TABLE).apply(cache, {
    rows: 'keep',
  });
  const store = new SqliteModelCacheStore({
    database: cache,
    table: CACHE_TABLE,
  });
  const model = wrapEmbeddingModel({
    model: embeddingModel(),
    middleware: embeddingCacheMiddleware({ store }),
  });
  const windows = options?.chunking;
  let chunking: ChunkingOptions = 'none';
  if (windows !== undefined) {
    // The embedder's own tokenizer counts each window, at the commit of the
    // model the Mac mini serves, read through the Hub's cache.
    const files = new HfFileSystem({
      repo: { type: 'model', name: 'Qwen/Qwen3-Embedding-0.6B' },
      revision: '97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3',
      cacheDir: getHFHubCachePath(),
    });
    await using tokenizerJson = await files.open('tokenizer.json');
    await using tokenizerConfig = await files.open('tokenizer_config.json');
    const tokenizer = new Tokenizer(
      JSON.parse(await tokenizerJson.readFile('utf8')),
      JSON.parse(await tokenizerConfig.readFile('utf8')),
    );
    chunking = {
      tokenizer: {
        name: 'Qwen/Qwen3-Embedding-0.6B',
        count: (text) => tokenizer.encode(text).ids.length,
      },
      ...windows,
    };
  }
  const { items, vectorizer } = searchIndex({
    // A snapshot can hold a slash, as a Hugging Face one does.
    path: join(
      INDEXES,
      [
        encodeURIComponent(snapshot),
        windows === undefined
          ? 'item'
          : `w${windows.maxTokens}o${windows.overlapTokens}`,
        encodeURIComponent(options?.tokenize ?? 'unicode61'),
        'sqlite',
      ].join('.'),
    ),
    model,
    chunking,
    tokenize: options?.tokenize,
  });
  const destination = vectorizer.into;
  {
    using database = open(destination.path);
    warehouse.apply(database, { rows: 'keep' });
  }
  const source = new IterableSource({
    identity: 'test-collection',
    streams: {
      documents: {
        description: 'The documents of the corpus of a test collection.',
        jsonSchema: {
          type: 'object',
          description: 'A document.',
          properties: {
            id: { type: 'string', description: 'The document id.' },
            title: {
              type: ['string', 'null'],
              description: 'The title of the item.',
            },
            text: {
              type: 'string',
              description: 'The description and the source of the item.',
            },
          },
          required: ['id', 'title', 'text'],
        },
        primaryKey: ['id'],
        // A BEIR document with no title is NULL, as an item with no source
        // is in the CLI's index.
        snapshot: () =>
          [...collection.corpus].map(([id, { title, text }]) => ({
            id,
            title: title ?? null,
            text,
          })),
      },
    },
  });
  await new Pipeline({
    clock: globalThis,
    history: new SQLiteSyncHistory(),
    connections: [
      new Connection({
        name: 'collection',
        source,
        destination,
        steps: [
          new Copy(source.streams.documents, items, {
            syncMode: 'full_refresh',
            destinationSyncMode: 'overwrite_dedup',
          }),
        ],
      }),
    ],
    derived: [vectorizer],
    admission: new SemaphoreSlim(1),
  }).run();

  // SqliteKeywordIndex loads @zukhruf/retrieval's native scoring into this
  // connection, so it must allow extensions.
  const database = open(destination.path, {
    readOnly: true,
    allowExtension: true,
  });
  scope.defer(() => database.close());
  // A row that the model failed leaves the run resolved, and its passage
  // out of every search by meaning (the vectorizer's README, docs_status).
  const status = database
    .prepare(`SELECT * FROM "${vectorizer.name}_status"`)
    .get();
  if (
    status?.['state'] !== 'current' ||
    status['pending_sources'] !== 0 ||
    status['pending_vectors'] !== 0 ||
    status['failed_sources'] !== 0 ||
    status['failed_vectors'] !== 0
  )
    throw new Error(
      `The search index of ${destination.path} is not whole: ${JSON.stringify(status)}`,
    );
  const counted = database
    .prepare(`SELECT count(*) AS count FROM "${vectorizer.contract.passages}"`)
    .get();
  return {
    database,
    contract: vectorizer.contract,
    model,
    store,
    // Each passage of the index, so this topK leaves no match out.
    passageCount: Number(counted?.['count']),
  };
}
