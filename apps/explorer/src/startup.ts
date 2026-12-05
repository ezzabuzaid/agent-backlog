import z from 'zod';

// Every key of process.env that the explorer's API reads, checked once when
// the dev server loads it.
const env = z.object({
  // The origin of an agent-backlog serve that the API reads, such as
  // http://127.0.0.1:47801; unset, it opens the database of this machine.
  AGENT_BACKLOG_URL: z.url({ protocol: /^https?$/ }).optional(),
});

const result = env.safeParse(process.env);
if (!result.success) {
  throw new Error(z.prettifyError(result.error));
}

declare global {
  namespace NodeJS {
    interface ProcessEnv extends z.infer<typeof env> {}
  }
}
