import type { EmbeddingModelV4 } from '@ai-sdk/provider';
import { EXPERIMENTAL_EMBEDDING_MODEL_MAX_INPUT_BYTES_PER_CALL as MAX_INPUT_BYTES_PER_CALL } from '@ai-sdk/provider-utils';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { unavailableEmbeddingModel } from '@zukhruf/model-middleware';
import { wrapEmbeddingModel } from 'ai';

const MODEL = 'perplexity/pplx-embed-v1-0.6b';
const HOST = 'perplexity';
// Hosts give different vectors for one text, so the stored vectors name theirs.
const MODEL_ID = `${MODEL}:${HOST}`;

/** The search by meaning has no key for OpenRouter. */
export class OpenRouterKeyMissingError extends Error {
  override readonly name = 'OpenRouterKeyMissingError';

  constructor() {
    super(
      `--similar needs OPENROUTER_API_KEY: the OpenRouter key that embeds the items and the text with ${MODEL}. With AGENT_BACKLOG_URL set, the server there needs it.`,
    );
  }
}

/**
 * The hosted model that embeds the items and the queries, both as they are:
 * its maker trained it without an instruction
 * (https://huggingface.co/perplexity-ai/pplx-embed-v1-0.6b). The key is
 * optional because a keyword search needs no model: without it, each call
 * fails at once with OpenRouterKeyMissingError and sends no request, and the
 * index keeps the row to embed it on a later pass.
 */
export function embeddingModel(apiKey: string | undefined): EmbeddingModelV4 {
  if (apiKey === undefined) {
    return unavailableEmbeddingModel({
      provider: 'openrouter',
      modelId: MODEL_ID,
      error: () => new OpenRouterKeyMissingError(),
    });
  }
  return wrapEmbeddingModel({
    model: Object.assign(
      createOpenRouter({ apiKey }).textEmbeddingModel(MODEL, {
        // The backlog is private: `zdr` requires a host with zero data
        // retention. The provider's own type of these preferences has no zdr.
        extraBody: { provider: { only: [HOST], zdr: true } },
      }),
      // OpenRouter refuses a request whose texts together pass the model's
      // 32,000 tokens, and a token holds at least one byte.
      { [MAX_INPUT_BYTES_PER_CALL]: 32_000 },
    ),
    // With an empty list, wrapEmbeddingModel ignores its own modelId option.
    middleware: { specificationVersion: 'v4', overrideModelId: () => MODEL_ID },
  });
}
