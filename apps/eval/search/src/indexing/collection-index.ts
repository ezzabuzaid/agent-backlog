import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Topics } from '@capricious/collections';
import { Connection, Copy, IterableSource, Pipeline } from '@eltjs/elt';
import { SQLiteSyncHistory, warehouse } from '@eltjs/elt-sqlite';
import type { ChunkingOptions } from '@eltjs/vectorizer/sqlite';
import { Tokenizer } from '@huggingface/tokenizers';
import { SemaphoreSlim } from '@zukhruf/async';
import { SqliteDatabase } from '@zukhruf/database/sqlite';
import { readFile } from '@zukhruf/fs';
import {
  ModelCacheStore,
  embeddingCacheMiddleware,
  unavailableEmbeddingModel,
} from '@zukhruf/model-middleware';
import { SingleFlight } from '@zukhruf/single-flight';
import {
  FlightInterruptedError,
  SocketStore,
} from '@zukhruf/single-flight/socket';
import { UnavailableError, open } from '@zukhruf/sqlite-open';
import { wrapEmbeddingModel } from 'ai';
import { z } from 'zod';

import { hfDownload } from '../hf-download.ts';
import { searchIndex } from '../search/search-index.ts';
import { settings } from '../startup.ts';
import { hostedEmbedder } from './embedding-model.ts';
import { type IndexFolder, indexes } from './index-folder.ts';

// Every vector the embedding model gave, by its text, so an index of another
// snapshot of the same documents calls the model for none; and every score the
// reranker gave, by its query and document, so a re-run reads the first
// answer: a hosted reranker's scores drift between identical calls (#8124).
// Its folder holds what was paid for, and nothing removes a file of it.
// With mode=rw SQLite opens the file and never makes it: an empty cache in
// its place pays for every answer again.
const CACHE = new URL(
  '../../output/cache/paid/model-cache.sqlite?mode=rw',
  import.meta.url,
);
const CACHE_TABLE = 'model_cache';

function openPaidCache(path: URL) {
  try {
    return open(path, { timeout: 10_000 });
  } catch (error) {
    if (!(error instanceof UnavailableError)) throw error;
    throw new Error(
      `The paid model cache ${fileURLToPath(path)} is missing, or this process has no access to it. Move the machine's model-cache.sqlite there: a run never makes an empty one, which would pay for every vector and score again. For a machine that never had one, see "The paid cache" in apps/eval/search/README.md.`,
      { cause: error },
    );
  }
}

const indexStatus = z.object({
  state: z.string(),
  pending_sources: z.number(),
  failed_sources: z.number(),
  pending_vectors: z.number(),
  failed_vectors: z.number(),
});
type IndexStatus = z.infer<typeof indexStatus>;

type IndexOptions = {
  readonly chunking?: {
    readonly maxTokens: number;
    readonly overlapTokens: number;
  };
  readonly tokenize?: string;
};

/** Indexes test collections into the files of one folder. */
export class CollectionIndexes {
  readonly #folder: IndexFolder;
  readonly #paidCache: URL;
  readonly #embedder: ReturnType<typeof wrapEmbeddingModel>;

  constructor(options: {
    readonly folder: IndexFolder;
    readonly paidCache: URL;
    readonly embedder: ReturnType<typeof wrapEmbeddingModel>;
  }) {
    this.#folder = options.folder;
    this.#paidCache = options.paidCache;
    this.#embedder = options.embedder;
  }

  /**
   * Indexes a test collection for a search by words. It asks no embedding
   * model, so a passage can have no vector yet, and the contract names no
   * table of vectors. A search by meaning reads the same file, and elt makes a
   * vector again when the name of its model changes, so the model that refuses
   * here has the name of the one that embeds.
   */
  async words(
    collection: Topics,
    scope: AsyncDisposableStack,
    snapshot: string,
    options?: IndexOptions,
  ) {
    const {
      database,
      contract: { passages, index },
      passageCount,
    } = await this.#build(
      collection,
      scope,
      snapshot,
      unavailableEmbeddingModel({
        provider: this.#embedder.provider,
        modelId: this.#embedder.modelId,
        error: () => new Error('A search by words embeds no passage.'),
      }),
      ['pending_sources', 'failed_sources'],
      options,
    );
    return { database, contract: { passages, index }, passageCount };
  }

  /**
   * Indexes a test collection for a search by meaning: every passage has its
   * vector.
   */
  async vectors(
    collection: Topics,
    scope: AsyncDisposableStack,
    snapshot: string,
    options?: IndexOptions,
  ) {
    return await this.#build(
      collection,
      scope,
      snapshot,
      this.#embedder,
      [
        'pending_sources',
        'failed_sources',
        'pending_vectors',
        'failed_vectors',
      ],
      options,
    );
  }

  /**
   * Indexes a test collection as agent-backlog's CLI indexes the backlog: an
   * elt pipeline copies the documents into the snapshot's file, and the
   * CLI's vectorizer keeps one passage, its vector and its keywords for each,
   * or with `chunking` one for each window of the embedder's tokens, whose
   * source is its document. The retrievers read the file until the scope ends.
   * The snapshot of the collection's files names the file. An index with a row
   * in one of the `mustBeZero` counts is not whole.
   */
  async #build(
    collection: Topics,
    scope: AsyncDisposableStack,
    snapshot: string,
    embedder: ReturnType<typeof wrapEmbeddingModel>,
    mustBeZero: readonly Exclude<keyof IndexStatus, 'state'>[],
    options: IndexOptions | undefined,
  ) {
    scope.use(await this.#folder.hold(snapshot));
    const cache = openPaidCache(this.#paidCache);
    scope.defer(() => cache.close());
    const store = new ModelCacheStore(new SqliteDatabase(cache), {
      table: CACHE_TABLE,
    });
    const model = wrapEmbeddingModel({
      model: embedder,
      middleware: embeddingCacheMiddleware({ store }),
    });
    const windows = options?.chunking;
    let chunking: ChunkingOptions = 'none';
    if (windows !== undefined) {
      // The embedder's own tokenizer counts each window, read through the Hub's
      // cache.
      const files = await hfDownload(
        'https://huggingface.co',
        { type: 'model', name: 'perplexity-ai/pplx-embed-v1-0.6b' },
        '2c4d510dd4a732063c31a0f70193e35067b51fd8',
        ['tokenizer.json', 'tokenizer_config.json'],
      );
      const tokenizer = new Tokenizer(
        z
          .looseObject({})
          .parse(JSON.parse(await readFile(files, 'tokenizer.json', 'utf8'))),
        z
          .looseObject({})
          .parse(
            JSON.parse(await readFile(files, 'tokenizer_config.json', 'utf8')),
          ),
      );
      chunking = {
        tokenizer: {
          name: 'perplexity-ai/pplx-embed-v1-0.6b',
          count: (text) => tokenizer.encode(text).ids.length,
        },
        ...windows,
      };
    }
    const { items, vectorizer } = searchIndex({
      // One file for each snapshot of a collection, chunking and tokenizer of
      // its keyword index, as Pyserini names an index <corpus>.<representation>:
      // two of them in one file would make elt build it again at each switch.
      path: this.#folder.indexPath(
        snapshot,
        [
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
          snapshot: async function* () {
            for await (const [id, { title, text }] of collection.corpus)
              yield { id, title: title ?? null, text };
          },
        },
      },
    });
    const pipeline = new Pipeline({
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
    });
    const isWhole = (status: IndexStatus) =>
      status.state === 'current' &&
      mustBeZero.every((count) => status[count] === 0);
    {
      // elt lets the newest load of a connection close the earlier one, so
      // callers that index one file at once, as the workers of a capricious run
      // do, share one load, whatever each needs of the file.
      await using flights = new SocketStore<IndexStatus>(
        join(this.#folder.path, 'flights'),
        {
          codec: {
            encode: (status) => JSON.stringify(status),
            decode: (status) => indexStatus.parse(JSON.parse(status)),
          },
          clock: globalThis,
        },
      );
      const flight = new SingleFlight(flights);
      const load = async () => {
        {
          using database = open(destination.path);
          // As in backlog-search.ts of packages/search: elt 0.24.103 has no use
          // for this record, and apply keeps no removed table that has a row.
          database.exec('DROP TABLE IF EXISTS "_elt_copies"');
          warehouse.apply(database, { rows: 'keep' });
        }
        await pipeline.run();
        // A row that failed leaves the run resolved, and its passage out of the
        // search (the vectorizer's README, docs_status).
        using database = open(destination.path, { readOnly: true });
        const status = indexStatus.parse(
          database.prepare(`SELECT * FROM "${vectorizer.name}_status"`).get(),
        );
        if (!isWhole(status))
          throw new Error(
            `The search index of ${destination.path} is not whole: ${JSON.stringify(status)}`,
          );
        return status;
      };
      // A load by words is whole for its own caller and can lack the vectors
      // that a caller who joined it needs. The load that a caller leads is
      // whole for it or throws, so only a caller who joined asks again. So does
      // a caller whose leader was stopped: the vectors it got are in the cache.
      for (;;) {
        try {
          const { value } = await flight.run(destination.path, load);
          if (isWhole(value)) break;
        } catch (error) {
          if (!(error instanceof FlightInterruptedError)) throw error;
        }
      }
    }

    // SqliteKeywordIndex loads @zukhruf/retrieval's native scoring into this
    // connection, so it must allow extensions.
    const database = open(destination.path, {
      readOnly: true,
      allowExtension: true,
    });
    scope.defer(() => database.close());
    const counted = database
      .prepare(
        `SELECT count(*) AS count FROM "${vectorizer.contract.passages}"`,
      )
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
}

const collectionIndexes = new CollectionIndexes({
  folder: indexes,
  paidCache: CACHE,
  embedder: hostedEmbedder,
});

/** Indexes a collection of this project for a search by words. */
export async function indexCollection(
  ...args: Parameters<CollectionIndexes['words']>
) {
  return await collectionIndexes.words(...args);
}

/** Indexes a collection of this project for a search by meaning. */
export async function indexVectors(
  ...args: Parameters<CollectionIndexes['vectors']>
) {
  if (settings.OPENROUTER_API_KEY === undefined)
    throw new Error(
      `A search by meaning needs OPENROUTER_API_KEY: ${hostedEmbedder.modelId} on OpenRouter embeds the documents and the queries.`,
    );
  return await collectionIndexes.vectors(...args);
}
