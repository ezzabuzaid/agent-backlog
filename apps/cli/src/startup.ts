import z from 'zod';

// Every key of process.env that agent-backlog reads, checked once at boot.
const env = z.object({
  // The origin of an agent-backlog serve that runs every command, such as
  // http://127.0.0.1:47801; unset, the CLI opens the database of this machine.
  AGENT_BACKLOG_URL: z.url({ protocol: /^https?$/ }).optional(),
  // Claude Code sets it in each session; a write with it records an event of
  // that session.
  CLAUDE_CODE_SESSION_ID: z.string().optional(),
  // The OpenAI-compatible base URL of the llama.cpp server of --similar, such
  // as http://127.0.0.1:8080/v1; unset, --similar fails and keywords work.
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
