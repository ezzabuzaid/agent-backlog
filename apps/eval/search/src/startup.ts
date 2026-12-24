import { z } from 'zod';

const env = z.object({
  // The OpenAI-compatible base URL of the llama.cpp server that embeds the
  // documents and queries, as agent-backlog's --similar reads it. Only the
  // systems that search by meaning need it.
  AGENT_BACKLOG_EMBEDDING_URL: z.url({ protocol: /^https?$/ }).optional(),
  // The key of the systems that rerank on OpenRouter (similar-reranked and
  // similar-reranked-backlog); the other systems run without it.
  OPENROUTER_API_KEY: z.string().min(1).optional(),
});

export const settings = env.parse(process.env);
