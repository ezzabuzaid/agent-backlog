import { parseArgs } from 'node:util';

const CLI_COMMANDS = [
  'add',
  'doctor',
  'explore',
  'list',
  'repos',
  'show',
  'stats',
  'update',
  'done',
  'reopen',
  'remove',
  'wait',
  'ask',
  'decide',
  'met',
  'ready',
  'decisions',
  'serve',
] as const;

export type CliCommand = (typeof CLI_COMMANDS)[number];

export function parseCliArguments(args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      after: { type: 'string', multiple: true },
      clean: { type: 'string', multiple: true },
      note: { type: 'string' },
      port: { type: 'string' },
      published: { type: 'string', multiple: true },
      until: { type: 'string', multiple: true },
      'all-repos': { type: 'boolean', default: false },
      description: { type: 'string', short: 'd' },
      help: { type: 'boolean', short: 'h', default: false },
      ids: { type: 'string' },
      json: { type: 'boolean', default: false },
      kind: { type: 'string', short: 'k' },
      limit: { type: 'string' },
      repo: { type: 'string', short: 'r' },
      search: { type: 'string' },
      session: { type: 'string' },
      similar: { type: 'string' },
      source: { type: 'string', short: 's' },
      status: { type: 'string' },
      title: { type: 'string', short: 't' },
      'work-type': { type: 'string', short: 'w' },
      yes: { type: 'boolean', short: 'y', default: false },
    },
  });

  const [command, ...operands] = positionals;
  return { command, operands, values };
}

export function isCliCommand(value: unknown): value is CliCommand {
  return CLI_COMMANDS.some((command) => command === value);
}
