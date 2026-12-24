import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { wrapEmbeddingModel } from 'ai';

import { settings } from '../startup.ts';

/**
 * The model that embeds the documents and the queries of every search by
 * meaning. It embeds both as they are: its maker trained it without an
 * instruction (https://huggingface.co/perplexity-ai/pplx-embed-v1-0.6b).
 */
export const hostedEmbedder = wrapEmbeddingModel({
  model: createOpenRouter({
    apiKey: settings.OPENROUTER_API_KEY,
  }).textEmbeddingModel('perplexity/pplx-embed-v1-0.6b', {
    // The backlog's text is private: `zdr` requires a host with zero data
    // retention. A host with Safety Retention, which may keep prompts to
    // prevent abuse, is excluded only when the account's privacy setting is
    // "ZDR only"
    // (https://openrouter.ai/docs/guides/routing/provider-selection). The
    // provider's own type of these preferences has no zdr. `only` pins the
    // host: hosts give different vectors for one text, so one makes them all.
    extraBody: { provider: { only: ['perplexity'], zdr: true } },
  }),
  middleware: {
    specificationVersion: 'v4',
    // OpenRouter refuses a request whose texts together pass the model's
    // context, here 32,000 tokens. The longest text, a cut item, has 1,467
    // tokens, and elt embeds 64 rows at a time.
    overrideMaxEmbeddingsPerCall: () => 16,
  },
});
