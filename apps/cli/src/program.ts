import './startup.ts';

import { runProgram } from './cli/command-layer.ts';
import { COMMANDS, RENAMED } from './cli/commands.ts';

const HELP_TEXT = `
Kinds (what the item is):
  feature | defect | risk | debt

Work types (how the work entered):
  business | internal | change | unplanned

Sessions:
  Each write run with CLAUDE_CODE_SESSION_ID set records an event of that
  session; items list --session lists them.

Modes:
  --json, --non-interactive, CI, an agent (CLAUDECODE, AI_AGENT) or a stdin
  or stderr that is no terminal: no prompt; a missing input fails with exit 2.
  Exit codes: 0 success, 1 failure, 2 usage or missing input, 130 cancelled.
  help --json, or <command> --help --json, prints the commands as data.

Storage:
  One global database for all repositories at ~/.agent-backlog/backlog.sqlite
  The search index at ~/.agent-backlog/search.sqlite, made again when deleted

Server:
  serve answers every command for the database of its machine, searches too.
  With AGENT_BACKLOG_URL set (such as http://127.0.0.1:47801), each command
  but doctor --on-copy runs on that server, and fails when it does not answer;
  Git and npm checks still run here.

Search by meaning (items list --similar):
  OPENROUTER_API_KEY is the OpenRouter key that embeds the items and the text
  with perplexity/pplx-embed-v1-0.6b, at Perplexity with zero data retention.
  With AGENT_BACKLOG_URL set, the server there needs it.
`;

// A reader that closes the pipe early (`| head`) ends the run quietly, as git
// and coreutils do: the shell sees 141, 128 + SIGPIPE (#7250).
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') process.exit(141);
  throw error;
});

await runProgram(
  { commands: COMMANDS, renamed: RENAMED, helpText: HELP_TEXT },
  process.argv.slice(2),
);
