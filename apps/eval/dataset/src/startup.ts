import { z } from 'zod';

const env = z.object({
  // A write token of the private dataset: each builder reads a snapshot of it
  // and uploads the files it builds.
  HF_TOKEN: z.string().min(1),
  // The key of OpenRouter, where synthetic-queries.ts generates the synthetic
  // queries; the other builders run without it.
  OPENROUTER_API_KEY: z.string().min(1).optional(),
});

export const settings = env.parse(process.env);
