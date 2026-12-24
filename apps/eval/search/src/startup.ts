import { z } from 'zod';

const env = z.object({
  // The key of the systems that search by meaning, whose embedding model and
  // reranker are on OpenRouter; the systems by words run without it.
  OPENROUTER_API_KEY: z.string().min(1).optional(),
});

export const settings = env.parse(process.env);
