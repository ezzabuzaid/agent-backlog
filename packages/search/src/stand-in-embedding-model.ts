import type { EmbeddingModelV4 } from '@ai-sdk/provider';
import { wrapEmbeddingModel } from 'ai';

import { EMBEDDING_DIMENSIONS } from './backlog-search.ts';
import { embeddingModel } from './embedding-model.ts';

/**
 * Answers in place of the hosted model, under the same provider and model id,
 * so the stored vectors stay valid. It sends nothing and counts the texts that
 * the hosted model would get. The texts that hold a word of `alike` mean the
 * same to it, and every other text means something else.
 */
export class StandInEmbeddingModel {
  readonly model: EmbeddingModelV4;
  #texts = 0;

  constructor(alike: readonly string[]) {
    this.model = wrapEmbeddingModel({
      model: embeddingModel(undefined),
      middleware: {
        specificationVersion: 'v4',
        wrapEmbed: async ({ params }) => {
          this.#texts += params.values.length;
          return {
            embeddings: params.values.map((text) =>
              unitVector(alike.some((word) => text.includes(word)) ? 0 : 1),
            ),
            warnings: [],
          };
        },
      },
    });
  }

  get texts(): number {
    return this.#texts;
  }
}

function unitVector(axis: number): number[] {
  return Array.from({ length: EMBEDDING_DIMENSIONS }, (_, index) =>
    index === axis ? 1 : 0,
  );
}
