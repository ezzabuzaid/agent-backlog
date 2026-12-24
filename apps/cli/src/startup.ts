import z from 'zod';

// Every key of process.env that agent-backlog reads, checked once at boot.
const env = z.object({
  // The origin of an agent-backlog serve that runs every command, such as
  // http://127.0.0.1:47801; unset, the CLI opens the database of this machine.
  AGENT_BACKLOG_URL: z.url({ protocol: /^https?$/ }).optional(),
  // Claude Code sets it in each session; a write with it records an event of
  // that session.
  CLAUDE_CODE_SESSION_ID: z.string().optional(),
  // The OpenRouter key of --similar; unset or empty, --similar fails and
  // keywords work. A shell whose key lookup fails exports it empty, and that
  // must not stop the commands that need no key.
  OPENROUTER_API_KEY: z.string().optional(),
  // Set by a CI runner or an agent: a run with any of them never prompts
  // (vercel.com/design/cli, "Resolve modes independently"). Claude Code sets
  // CLAUDECODE and CLAUDE_CODE_ENTRYPOINT; AI_AGENT is the cross-vendor name.
  CI: z.string().optional(),
  CLAUDECODE: z.string().optional(),
  CLAUDE_CODE_ENTRYPOINT: z.string().optional(),
  AI_AGENT: z.string().optional(),
  // Set by --no-color, or by the caller: no color in the output
  // (no-color.org); node:util's styleText, which clack uses, reads it.
  NO_COLOR: z.string().optional(),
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
