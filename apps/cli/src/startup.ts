import z from 'zod';

// Every key of process.env that agent-backlog reads, checked once at boot.
const env = z.object({
  // The origin of an agent-backlog serve that runs every command, such as
  // http://127.0.0.1:47801; unset, the CLI opens the database of this machine.
  AGENT_BACKLOG_URL: z.url({ protocol: /^https?$/ }).optional(),
  // Claude Code sets it in each session; a write with it records an event of
  // that session.
  CLAUDE_CODE_SESSION_ID: z.string().optional(),
  // The key of --similar; without it the CLI reads the macOS Keychain, or on
  // Linux the systemd credential openrouter.agent-backlog.
  OPENROUTER_API_KEY: z.string().optional(),
  // systemd sets it in a service that loads credentials; the CLI reads the
  // OpenRouter key from its openrouter.agent-backlog file.
  CREDENTIALS_DIRECTORY: z.string().optional(),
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
