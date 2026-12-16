import { z } from 'zod';

const env = z.object({
  // A token of the private dataset: a builder reads a pinned revision of it.
  // The publish targets give the same variable to `hf upload`, which needs it
  // to write.
  HF_TOKEN: z.string().min(1),
  // The key of OpenRouter, where synthetic-queries.ts generates the synthetic
  // queries; the other builders run without it.
  OPENROUTER_API_KEY: z.string().min(1).optional(),
});

export const settings = env.parse(process.env);
