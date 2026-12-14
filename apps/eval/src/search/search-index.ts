import { SQLiteDestination, type SQLiteTable } from '@eltjs/elt-sqlite';
import { type ChunkingOptions, Vectorizer } from '@eltjs/vectorizer/sqlite';
import { wrapEmbeddingModel } from 'ai';

import {
  EMBEDDED_CHARACTERS,
  EMBEDDING_DIMENSIONS,
} from '@agent-backlog/search';

import type { WrappableModel } from './embedding-model.ts';

const VECTORIZER = 'backlog';

/**
 * The tables of the search index of one test collection. Building them
 * writes nothing. `chunking` is `'none'` for one passage of each item, as the
 * CLI's, or windows of the embedder's tokens. `tokenize` is FTS5's tokenize
 * argument of the keyword index; with none, the index has SQLite's own,
 * `unicode61`, as the CLI's.
 */
export function searchIndex(options: {
  readonly path: string;
  readonly model: WrappableModel;
  readonly chunking: ChunkingOptions;
  readonly tokenize?: string;
}): { readonly items: SQLiteTable; readonly vectorizer: Vectorizer } {
  const destination = new SQLiteDestination({ path: options.path });
  const items = destination.table('items');
  // Graphemes, so a cut never splits an emoji or a letter from its accent.
  const graphemes = new Intl.Segmenter();
  const vectorizer = new Vectorizer({
    into: destination,
    from: items,
    name: VECTORIZER,
    description: 'Backlog items as passages, their vectors and keywords.',
    key: 'id',
    loading: { columns: ['title', 'text'] },
    chunking: options.chunking,
    embedding: {
      // The wrapper keeps the provider and model id, so the stored vectors
      // stay those of the model; the query side cuts nothing. A window
      // already fits the model by its count of tokens, so only a whole item
      // is cut.
      model:
        options.chunking === 'none'
          ? wrapEmbeddingModel({
              model: options.model,
              middleware: {
                specificationVersion: 'v4',
                transformParams: async ({ params }) => ({
                  ...params,
                  values: params.values.map((value) =>
                    Iterator.from(graphemes.segment(value))
                      .take(EMBEDDED_CHARACTERS)
                      .map(({ segment }) => segment)
                      .toArray()
                      .join(''),
                  ),
                }),
              },
            })
          : options.model,
      dimensions: EMBEDDING_DIMENSIONS,
      clock: globalThis,
    },
    ...(options.tokenize === undefined
      ? {}
      : { keywords: { tokenize: options.tokenize } }),
  });
  return { items, vectorizer };
}
