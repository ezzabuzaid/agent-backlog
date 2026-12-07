import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { EmbeddingModelV4 } from '@ai-sdk/provider';

const PROVIDER = 'llama.cpp';
const MODEL = 'Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0';

/** The search by meaning has no embedding server to ask. */
export class EmbeddingServerMissingError extends Error {
  override readonly name = 'EmbeddingServerMissingError';

  constructor() {
    super(
      `--similar needs AGENT_BACKLOG_EMBEDDING_URL: the OpenAI-compatible base URL, such as http://127.0.0.1:8080/v1, of a llama.cpp server that serves ${MODEL} with --embeddings --pooling last.`,
    );
  }
}

/**
 * Qwen3-Embedding-0.6B on the llama.cpp server of `baseURL`. The URL is
 * optional because a keyword search needs no model: without it, each call
 * fails at once with EmbeddingServerMissingError and sends no request, and
 * the index keeps the row to embed it on a later pass.
 */
export function embeddingModel(baseURL: string | undefined): EmbeddingModelV4 {
  if (baseURL !== undefined) {
    return createOpenAICompatible({ name: PROVIDER, baseURL }).embeddingModel(
      MODEL,
    );
  }
  return {
    specificationVersion: 'v4',
    provider: `${PROVIDER}.embedding`,
    modelId: MODEL,
    maxEmbeddingsPerCall: undefined,
    supportsParallelCalls: false,
    doEmbed: () => Promise.reject(new EmbeddingServerMissingError()),
  };
}
