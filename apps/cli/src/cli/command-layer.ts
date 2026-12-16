import * as clack from '@clack/prompts';
import {
  Command,
  type CommandUnknownOpts,
  type CommanderError,
  type OptionValues,
} from '@commander-js/extra-typings';

import type { Backlog, ItemSearch } from '@agent-backlog/backlog';
import { RemoteBacklog } from '@agent-backlog/backlog-remote';
import {
  BacklogRepository,
  getBacklogDirectory,
} from '@agent-backlog/backlog-store';

import {
  CliError,
  invalidArguments,
  nextCommand,
  toCliError,
} from './errors.ts';
import { LocalSearch } from './local-search.ts';
import { type Modes, resolveModes } from './modes.ts';
import { writeError } from './output.ts';
import { type Confirmation, Prompts } from './prompts.ts';

/** The options of every command. */
export function rootCommand() {
  return new Command('agent-backlog')
    .description('agent-backlog — a local backlog for coding agents')
    .option('--json', 'Machine-readable output')
    .option(
      '--non-interactive',
      'Never prompt; fail with the missing input instead',
    );
}

export type GlobalOptions = ReturnType<ReturnType<typeof rootCommand>['opts']>;

/** A command before it declares its operands and options. */
type Bare = Command<[], Record<never, never>, GlobalOptions>;

/**
 * The consent a command's effect needs (vercel.com/design/cli, "Bind consent
 * to consequences"): ordinary none, destructive a yes or no that
 * `--yes` gives.
 */
export type Consent = 'ordinary' | 'destructive';

/** The words of one run, after the bin. */
interface Run {
  readonly argv: readonly string[];
}

/** A command of the table, attached to its parent when the program is built. */
export interface CommandNode {
  readonly name: string;
  readonly summary: string;
  /** Offered by the menu of a bare `agent-backlog` in a terminal. */
  readonly inMenu: boolean;
  attach(parent: CommandUnknownOpts, run: Run): void;
}

interface Invocation<Args extends unknown[], Opts extends OptionValues> {
  readonly operands: Args;
  readonly options: ReturnType<
    Command<Args, Opts, GlobalOptions>['optsWithGlobals']
  >;
  readonly modes: Modes;
  readonly prompts: Prompts;
  /** The Claude Code session that runs the CLI; none outside Claude Code. */
  readonly session: string | undefined;
  /** Asks the consent of the command's tier; an ordinary command never asks. */
  confirm(request: Confirmation): Promise<void>;
}

interface BacklogInvocation<
  Args extends unknown[],
  Opts extends OptionValues,
> extends Invocation<Args, Opts> {
  /** The local database, or the server of AGENT_BACKLOG_URL. */
  readonly repository: Backlog;
  /** The searches of the same backlog's index. */
  readonly search: ItemSearch;
}

interface CommandSpec<Args extends unknown[], Opts extends OptionValues> {
  readonly name: string;
  readonly summary: string;
  readonly consent: Consent;
  /** Its operands and its own options; another command's option is unknown here. */
  declare(command: Bare): Command<Args, Opts, GlobalOptions>;
  /** Commands under this one, such as `repos move`. */
  readonly commands?: readonly CommandNode[];
}

interface BacklogCommandSpec<
  Args extends unknown[],
  Opts extends OptionValues,
> extends CommandSpec<Args, Opts> {
  /** How the command opens the backlog: doctor only reads it. */
  readonly access: 'read-write' | 'read-only';
  run(invocation: BacklogInvocation<Args, Opts>): Promise<void>;
}

interface StandaloneCommandSpec<
  Args extends unknown[],
  Opts extends OptionValues,
> extends CommandSpec<Args, Opts> {
  run(invocation: Invocation<Args, Opts>): Promise<void>;
}

/** A command that runs on the backlog: the local database or a server. */
export function backlogCommand<
  Args extends unknown[],
  Opts extends OptionValues,
>(spec: BacklogCommandSpec<Args, Opts>): CommandNode {
  return leaf(spec, true, async (invocation) => {
    using backlog = openBacklog(spec.access);
    if (!invocation.modes.json) clack.intro('agent-backlog');
    await spec.run({ ...invocation, ...backlog });
    if (!invocation.modes.json) {
      clack.outro(process.exitCode === 1 ? 'Issues found.' : 'Done.');
    }
  });
}

/** A command that opens no backlog, such as `serve`. */
export function standaloneCommand<
  Args extends unknown[],
  Opts extends OptionValues,
>(spec: StandaloneCommandSpec<Args, Opts>): CommandNode {
  return leaf(spec, false, spec.run);
}

function leaf<Args extends unknown[], Opts extends OptionValues>(
  spec: CommandSpec<Args, Opts>,
  inMenu: boolean,
  execute: (invocation: Invocation<Args, Opts>) => Promise<void>,
): CommandNode {
  return {
    name: spec.name,
    summary: spec.summary,
    inMenu,
    attach(parent, run) {
      const bare: Bare = new Command(spec.name);
      const command = spec.declare(bare.description(spec.summary));
      if (spec.consent !== 'ordinary') {
        command.option('-y, --yes', 'Confirm without a prompt');
      }
      owned(command, run);
      for (const child of spec.commands ?? []) child.attach(command, run);
      command.action(async () => {
        const options = command.optsWithGlobals();
        const modes = resolveModes(options);
        const prompts = new Prompts(modes.interactive, run.argv);
        const yes = command.getOptionValue('yes') === true;
        const { consent } = spec;
        await execute({
          operands: command.processedArgs,
          options,
          modes,
          prompts,
          session: process.env.CLAUDE_CODE_SESSION_ID || undefined,
          confirm: async (request) => {
            if (consent === 'ordinary') return;
            await prompts.confirm(request, yes);
          },
        });
      });
      parent.addCommand(command);
    },
  };
}

/**
 * Runs the words of `argv` on the commands of `nodes`, and writes a failure
 * as its reason. A bare `agent-backlog` in a terminal asks for the command.
 */
export async function runProgram(
  nodes: readonly CommandNode[],
  argv: readonly string[],
  helpText: string,
): Promise<void> {
  const run: Run = { argv };
  const program = rootCommand().addHelpText('after', helpText);
  owned(program, run);
  for (const node of nodes) node.attach(program, run);
  program.action(async () => {
    const modes = resolveModes(program.opts());
    const name = await new Prompts(modes.interactive, argv).command(
      nodes
        .filter((node) => node.inMenu)
        .map((node) => ({ value: node.name, label: node.summary })),
    );
    await runProgram(nodes, [...argv, name], helpText);
  });
  try {
    await program.parseAsync([...argv], { from: 'user' });
  } catch (error) {
    if (error instanceof HelpShown) return;
    // commander reads no option after an unknown one, so --json there is
    // still the caller's mode.
    const json = program.opts().json === true || argv.includes('--json');
    writeError(toCliError(error), resolveModes({ ...program.opts(), json }));
  }
}

/**
 * Makes the host own a command's output and exit: commander writes nothing
 * and never exits; each of its refusals becomes a usage error of the
 * registry, which the program writes.
 */
function owned(command: CommandUnknownOpts, run: Run): void {
  command
    .configureOutput({
      writeOut: (text) => process.stdout.write(text),
      writeErr: () => {},
      outputError: () => {},
    })
    .configureHelp({ showGlobalOptions: true })
    .exitOverride((error) => {
      throw usageError(error, command, run);
    });
}

/** Help that commander printed; the run ends with exit 0. */
export class HelpShown extends Error {
  constructor() {
    super('Help shown.');
    this.name = 'HelpShown';
  }
}

function usageError(
  error: CommanderError,
  command: CommandUnknownOpts,
  run: Run,
): Error {
  if (error.exitCode === 0) return new HelpShown();
  const path = commandPath(command);
  const help = nextCommand([...path, '--help']);
  const message = error.message.replace(/^error: /, '');
  // The word that commander quotes in its message: the option or command.
  const quoted = /'([^']+)'/.exec(error.message)?.[1] ?? '';
  switch (error.code) {
    case 'commander.unknownOption':
      return new CliError({
        reason: 'unknown_option',
        message,
        data: { option: quoted },
        next: [help],
      });
    case 'commander.unknownCommand':
      return unknownCommand(message, quoted, help);
    case 'commander.excessArguments':
      // A command with subcommands that got another word: no such command.
      return command.commands.length > 0
        ? unknownCommand(
            `Unknown command "${command.args[0]}".`,
            command.args[0] ?? '',
            help,
          )
        : invalidArguments(message);
    case 'commander.missingArgument':
    case 'commander.help':
      return new CliError({
        reason: 'missing_value',
        message,
        data: { inputs: [`<${quoted || 'command'}>`] },
        next: [nextCommand([...run.argv, `<${quoted || 'command'}>`]), help],
      });
    case 'commander.optionMissingArgument':
      return missingOptionValue(message, quoted, command, run, help);
    default:
      return invalidArguments(message);
  }
}

/**
 * An option given without its value, such as `--kind`: the input is the
 * option with its placeholder, and the next command gives it in place of the
 * bare flag.
 */
function missingOptionValue(
  message: string,
  flags: string,
  command: CommandUnknownOpts,
  run: Run,
  help: ReturnType<typeof nextCommand>,
): CliError {
  const option = command.options.find((candidate) => candidate.flags === flags);
  const name = option?.long ?? option?.short ?? flags;
  const placeholder = /[<[][^>\]]+[>\]]/.exec(flags)?.[0] ?? '<value>';
  const input = [name, placeholder];
  const bare = run.argv.findLastIndex(
    (word) => word === option?.long || word === option?.short,
  );
  const rest = run.argv.filter((_, index) => index !== bare);
  return new CliError({
    reason: 'missing_value',
    message,
    data: { inputs: [input.join(' ')] },
    next: [nextCommand([...rest, ...input]), help],
  });
}

function unknownCommand(
  message: string,
  segment: string,
  help: ReturnType<typeof nextCommand>,
): CliError {
  return new CliError({
    reason: 'unknown_command',
    message,
    data: { segment },
    next: [help],
  });
}

/** The words of a command after the bin: `repos move`. */
function commandPath(command: CommandUnknownOpts): string[] {
  const path: string[] = [];
  for (
    let current: CommandUnknownOpts | null = command;
    current?.parent;
    current = current.parent
  ) {
    path.unshift(current.name());
  }
  return path;
}

/**
 * The server of AGENT_BACKLOG_URL when it is set, else the database of this
 * machine. A set URL never falls back to the local database: a server that
 * does not answer fails the command.
 */
function openBacklog(
  access: 'read-write' | 'read-only',
): { repository: Backlog; search: ItemSearch } & Disposable {
  if (process.env.AGENT_BACKLOG_URL) {
    const remote = new RemoteBacklog(process.env.AGENT_BACKLOG_URL);
    return { repository: remote, search: remote.search, [Symbol.dispose]() {} };
  }
  const directory = getBacklogDirectory();
  const store = new BacklogRepository(directory, {
    readOnly: access === 'read-only',
  });
  return {
    repository: store,
    search: new LocalSearch(directory, store),
    [Symbol.dispose]: () => store.close(),
  };
}
