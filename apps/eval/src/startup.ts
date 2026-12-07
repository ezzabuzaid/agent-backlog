import z from 'zod';

// Every key of process.env that the eval reads, checked once at load.
const env = z.object({
  // The OpenAI-compatible base URL of the llama.cpp server that embeds the
  // queries, as the CLI's --similar reads it; unset, the Mac mini's router.
  AGENT_BACKLOG_EMBEDDING_URL: z.url({ protocol: /^https?$/ }).optional(),
});

const result = env.safeParse(process.env);
if (!result.success) {
  process.stderr.write(`${z.prettifyError(result.error)}\n`);
  process.exit(1);
}

declare global {
  namespace NodeJS {
    interface ProcessEnv extends z.infer<typeof env> {}
  }
}
