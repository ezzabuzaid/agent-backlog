import { z } from 'zod';

const env = z.object({
  // The publish targets pass it to `hf upload`, which needs write access.
  HF_TOKEN: z.string().min(1),
  // Only the synthetic builder needs it.
  OPENROUTER_API_KEY: z.string().min(1).optional(),
});

export const settings = env.parse(process.env);
