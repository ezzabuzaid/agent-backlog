#!/usr/bin/env -S node --conditions=@agent-backlog/source
import './startup.ts';

import * as clack from '@clack/prompts';

import type { Backlog, ItemSearch } from '@agent-backlog/backlog';
import { RemoteBacklog } from '@agent-backlog/backlog-remote';
import {
  BacklogRepository,
  getBacklogDirectory,
} from '@agent-backlog/backlog-store';

import { type CliCommand, parseCliArguments } from './cli/arguments.ts';
import { runCommand } from './cli/commands.ts';
import { LocalSearch } from './cli/local-search.ts';
import { CliCancelledError, resolveCommand } from './cli/prompts.ts';
import { resolvePort, serve } from './cli/serve.ts';

const USAGE = `agent-backlog — a local backlog for coding agents

Usage:
  agent-backlog add <title> --kind <kind> --work-type <work-type> [options]
  agent-backlog doctor [--json]
  agent-backlog explore [filters]
  agent-backlog list [filters] [--json]
  agent-backlog list --ids <id,...> [filters] [--json]
  agent-backlog list --session <id> [--repo <name|id> | --all-repos] [--json]
  agent-backlog repos [--json]
  agent-backlog repos move <name|id> <new folder> [--json]
  agent-backlog show <id> [--json]
  agent-backlog stats [--repo <name|id> | --all-repos] [--json]
  agent-backlog update <id> [options]
  agent-backlog done <id> [--json]
  agent-backlog reopen <id> [--json]
  agent-backlog remove <id> [--yes] [--json]
  agent-backlog wait <id> <condition>... [--json]
  agent-backlog ask <id> <question> [--json]
  agent-backlog decide <id> <answer> [--json]
  agent-backlog met <until-condition-id> --note <text> [--json]
  agent-backlog ready [--repo <name|id> | --all-repos] [--json]
  agent-backlog decisions [--repo <name|id> | --all-repos] [--json]
  agent-backlog serve [--port <n>]

Kinds (what the item is):
  feature | defect | risk | debt

Work types (how the work entered):
  business | internal | change | unplanned

Conditions (add and wait; each can repeat):
      --after <id>              Another item must be done
      --published <pkg@range>   npm must have a version in the range
      --clean <repo:glob>       The repository has no uncommitted file there
      --until <text>            An event; mark it met with met --note

Options:
  -k, --kind <kind>          Item kind
  -w, --work-type <type>     How the work entered the system
  -r, --repo <name|id>       Select a registered repository; on update, move the
                             item there
      --all-repos            Include every registered repository
      --search <query>       Items containing every word
      --similar <text>       Items most like the text, by meaning and words
      --limit <n>            How many --similar items (default 10)
      --ids <id,...>         Only the items of these ids that exist, any
                             repository unless --repo
      --session <id>         Items a Claude Code session wrote, any status,
                             with its writes (sessionEvents in --json)
  -d, --description <text>  Full context
  -s, --source <text>       Agent, task, or session reference
  -t, --title <text>        Updated title
      --status <status>     open | done
      --note <text>         Why an until condition is met
      --port <n>            The port of serve on 127.0.0.1 (default 47801;
                            0 for any free port)
      --json                Machine-readable output
  -y, --yes                 Skip removal confirmation
  -h, --help                Show this help

Sessions:
  Each write (add, update, wait, met, ask, decide, done, reopen, remove) run
  with CLAUDE_CODE_SESSION_ID set records an event of that session.

Storage:
  One global database for all repositories at ~/.agent-backlog/backlog.sqlite
  The search index at ~/.agent-backlog/search.sqlite, made again when deleted

Server:
  serve answers every command for the database of its machine, searches too.
  With AGENT_BACKLOG_URL set (such as http://127.0.0.1:47801), each command
  runs on that server, and fails when it does not answer; Git and npm checks
  still run here.

Search by meaning (--similar):
  An OpenRouter API key in OPENROUTER_API_KEY, else the operating system's
  own secret store.
  macOS: the Keychain item of service openrouter and account agent-backlog.
    security add-generic-password -s openrouter -a agent-backlog -w
  Linux: the systemd encrypted credential openrouter.agent-backlog. A systemd
    service that loads it (LoadCredentialEncrypted=openrouter.agent-backlog)
    reads it from $CREDENTIALS_DIRECTORY; elsewhere the CLI decrypts
    ~/.config/credstore.encrypted/openrouter.agent-backlog with
    systemd-creds --user decrypt. Add it with the key on stdin:
    systemd-creds --user encrypt --name=openrouter.agent-backlog - \\
      ~/.config/credstore.encrypted/openrouter.agent-backlog
`;

function messageOf(error: unknown): string {
  return Error.isError(error) ? error.message : String(error);
}

// A reader that closes the pipe early (`| head`) ends the run quietly, as git
// and coreutils do: the shell sees 141, 128 + SIGPIPE (#7250).
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') process.exit(141);
  throw error;
});

async function main(): Promise<void> {
  const args = parseCliArguments(process.argv.slice(2));
  const json = args.values.json ?? false;
  try {
    await run(args, json);
  } catch (error) {
    // A --json caller reads stderr as text: one plain line, no clack frame (#7228).
    if (!json || error instanceof CliCancelledError) throw error;
    process.stderr.write(`${messageOf(error)}\n`);
    process.exitCode = 1;
  }
}

async function run(
  args: ReturnType<typeof parseCliArguments>,
  json: boolean,
): Promise<void> {
  if (args.values.help) {
    process.stdout.write(USAGE);
    return;
  }

  const command = await resolveCommand(args.command);
  if (command === 'serve') {
    await serve(resolvePort(args.values.port));
    return;
  }
  using backlog = openBacklog(command);

  if (!json) clack.intro('agent-backlog');

  await runCommand({ arguments: args, command, ...backlog });
  if (!json) {
    clack.outro(process.exitCode === 1 ? 'Issues found.' : 'Done.');
  }
}

/**
 * The server of AGENT_BACKLOG_URL when it is set, else the database of this
 * machine. A set URL never falls back to the local database: a server that
 * does not answer fails the command.
 */
function openBacklog(
  command: Exclude<CliCommand, 'serve'>,
): { repository: Backlog; search: ItemSearch } & Disposable {
  if (process.env.AGENT_BACKLOG_URL) {
    const remote = new RemoteBacklog(process.env.AGENT_BACKLOG_URL);
    return { repository: remote, search: remote.search, [Symbol.dispose]() {} };
  }
  const directory = getBacklogDirectory();
  const store = new BacklogRepository(directory, {
    readOnly: command === 'doctor',
  });
  return {
    repository: store,
    search: new LocalSearch(directory, store),
    [Symbol.dispose]: () => store.close(),
  };
}

main().catch((error: unknown) => {
  if (error instanceof CliCancelledError) {
    clack.cancel(error.message);
    process.exitCode = 0;
    return;
  }

  clack.log.error(messageOf(error));
  process.exitCode = 1;
});
