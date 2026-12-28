import { readFileSync } from 'node:fs';

import * as clack from '@clack/prompts';
import {
  Command,
  type CommandUnknownOpts,
  type CommanderError,
  Help,
  type OptionValues,
} from '@commander-js/extra-typings';
import z from 'zod';

import type {
  Backlog,
  BacklogViews,
  GitRepository,
  ItemSearch,
  ViewScope,
} from '@agent-backlog/backlog';
import { RemoteBacklog } from '@agent-backlog/backlog-remote';
import {
  BacklogRepository,
  getBacklogDirectory,
} from '@agent-backlog/backlog-store';
import {
  GitRepositoryRequiredError,
  resolveCurrentGitRepository,
} from '@agent-backlog/git-repository';
import { StoredViews } from '@agent-backlog/readiness';

import {
  CliError,
  type NextCommand,
  invalidArguments,
  nextCommand,
  toCliError,
} from './errors.ts';
import { LocalSearch } from './local-search.ts';
import { type Modes, resolveModes } from './modes.ts';
import { writeError } from './output.ts';
import { type Confirmation, Prompts } from './prompts.ts';

const VERSION = z
  .object({ version: z.string() })
  .parse(
    JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ),
  ).version;

/** The options of every command. */
export function rootCommand() {
  return new Command('agent-backlog')
    .description('agent-backlog — a local backlog for coding agents')
    .version(VERSION, '-v, --version', 'The version of agent-backlog')
    .option('--json', 'Machine-readable output')
    .option(
      '--non-interactive',
      'Never prompt; fail with the missing input instead',
    )
    .option('--no-color', 'No color in the output');
}

type GlobalOptions = ReturnType<ReturnType<typeof rootCommand>['opts']>;

/**
 * The highest consent a command's effect can need (vercel.com/design/cli,
 * "Bind consent to consequences"): ordinary none, destructive a yes or no,
 * severe the target typed out; `--yes` gives either.
 */
export type Consent = 'ordinary' | 'destructive' | 'severe';

/**
 * What a command needs resolved before it acts (vercel.com/design/cli,
 * "Resolve context before effects"): none; the repository of a read; the
 * repository a write files under, which it registers (setup); or an item or
 * condition whose global id is in argv, which needs nothing more.
 */
interface Contexts {
  none: undefined;
  item: undefined;
  condition: undefined;
  repository: ViewScope;
  setup: GitRepository;
}

export type ContextName = keyof Contexts;

/** The words of one run, after the bin. */
interface Run {
  readonly argv: readonly string[];
  /** The options of every command, once commander parsed the words. */
  readonly globals: () => GlobalOptions;
  /** The command lines of the old grammar and the paths that replaced them. */
  readonly renamed: Renamed;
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
  /** The options that the command declares, not those of every command. */
  readonly options: Opts;
  readonly modes: Modes;
  readonly prompts: Prompts;
  /** The Claude Code session that runs the CLI; none outside Claude Code. */
  readonly session: string | undefined;
  /** The words of the run after the bin, for a next command. */
  readonly argv: readonly string[];
  /** Asks the consent of the request's tier, or `--yes` gives it. */
  readonly confirm: (request: Confirmation) => Promise<void>;
}

interface BacklogInvocation<
  Args extends unknown[],
  Opts extends OptionValues,
  C extends ContextName,
> extends Invocation<Args, Opts> {
  /** The local database, or the server of AGENT_BACKLOG_URL. */
  readonly repository: Backlog;
  /** The searches of the same backlog's index. */
  readonly search: ItemSearch;
  /** The reads that answer a command in one call of the same backlog. */
  readonly views: BacklogViews;
  readonly context: Contexts[C];
}

interface CommandSpec<Args extends unknown[], Opts extends OptionValues> {
  readonly name: string;
  readonly summary: string;
  readonly consent: Consent;
  /** The shape of the --json result, as `help --json` shows it. */
  readonly result: string;
  /** Run when its group is given without a command, as `items` runs `items list`. */
  readonly isDefault?: true;
  /** Its operands and its own options; another command's option is unknown here. */
  declare(command: Command): Command<Args, Opts>;
}

interface BacklogCommandSpec<
  Args extends unknown[],
  Opts extends OptionValues,
  C extends ContextName,
> extends CommandSpec<Args, Opts> {
  readonly context: C;
  run(invocation: BacklogInvocation<Args, Opts, C>): Promise<void>;
}

interface StandaloneCommandSpec<
  Args extends unknown[],
  Opts extends OptionValues,
> extends CommandSpec<Args, Opts> {
  run(invocation: Invocation<Args, Opts>): Promise<void>;
}

/** What `help --json` tells of a command beyond its operands and options. */
interface LeafMeta {
  readonly consent: Consent;
  readonly context: ContextName;
  readonly result: string;
  readonly isDefault: boolean;
}

const LEAVES = new WeakMap<CommandUnknownOpts, LeafMeta>();

/** A command that runs on the backlog: the local database or a server. */
export function backlogCommand<
  Args extends unknown[],
  Opts extends OptionValues,
  C extends ContextName,
>(spec: BacklogCommandSpec<Args, Opts, C>): CommandNode {
  return leaf(
    spec,
    spec.context,
    (command) => contextOptions(command, spec.context),
    async (invocation, command) => {
      using backlog = openBacklog('read-write');
      const context = await CONTEXT_RESOLVERS[spec.context]({
        command,
        repository: backlog.repository,
        argv: invocation.argv,
      });
      await framed(invocation.modes, () =>
        spec.run({ ...invocation, ...backlog, context }),
      );
    },
  );
}

export async function framed(
  modes: Modes,
  work: () => Promise<void>,
): Promise<void> {
  if (!modes.json) clack.intro('agent-backlog');
  await work();
  if (!modes.json) {
    clack.outro(process.exitCode === 1 ? 'Issues found.' : 'Done.');
  }
}

/** A command that the layer opens no backlog for, such as `serve`. */
export function standaloneCommand<
  Args extends unknown[],
  Opts extends OptionValues,
>(spec: StandaloneCommandSpec<Args, Opts>): CommandNode {
  return leaf(
    spec,
    'none',
    () => {},
    (invocation) => spec.run(invocation),
  );
}

/**
 * A noun that groups its commands, as `items` groups `items list` and
 * `items create`; its default command runs when no command follows it.
 */
export function commandGroup(spec: {
  readonly name: string;
  readonly summary: string;
  readonly commands: readonly CommandNode[];
}): CommandNode {
  return {
    name: spec.name,
    summary: spec.summary,
    inMenu: true,
    attach(parent, run) {
      const group = new Command(spec.name).description(spec.summary);
      owned(group, run);
      for (const child of spec.commands) child.attach(group, run);
      parent.addCommand(group);
    },
  };
}

/** The options through which a command's context can be given. */
function contextOptions(command: CommandUnknownOpts, context: ContextName) {
  if (context === 'repository') {
    command
      .option(
        '-r, --repository <REPOSITORY>',
        'A registered repository, by name or ID',
      )
      .option('-a, --all', 'Every registered repository');
  }
  if (context === 'setup') {
    command.option(
      '-r, --repository <REPOSITORY>',
      'File it under a registered repository, by name or ID',
    );
  }
}

interface ContextInput {
  readonly command: CommandUnknownOpts;
  readonly repository: Backlog;
  readonly argv: readonly string[];
}

const CONTEXT_RESOLVERS: {
  [C in ContextName]: (input: ContextInput) => Promise<Contexts[C]>;
} = {
  none: async () => undefined,
  item: async () => undefined,
  condition: async () => undefined,
  repository: resolveRepositoryScope,
  async setup({ command, repository, argv }) {
    const selector = stringOption(command, 'repository');
    if (selector !== undefined) return await repository.getRepository(selector);
    return currentCheckout(argv);
  },
};

/**
 * `--repository`, else every repository with `--all` or an item selector
 * (an item ID names an item of any repository), else the checkout of the
 * working directory; the backlog resolves it when the command reads, and a
 * read never registers it.
 */
async function resolveRepositoryScope({
  command,
  argv,
}: ContextInput): Promise<ViewScope> {
  const selector = stringOption(command, 'repository');
  const all = command.getOptionValue('all') === true;
  if (selector !== undefined && all) {
    throw invalidArguments(
      'Use either --all or --repository, not both.',
      '--all',
      '--repository',
    );
  }
  if (selector !== undefined) return { kind: 'repository', selector };
  if (all || command.getOptionValue('item') !== undefined) {
    return { kind: 'all' };
  }
  return { kind: 'checkout', checkout: currentCheckout(argv) };
}

function currentCheckout(argv: readonly string[]): GitRepository {
  try {
    return resolveCurrentGitRepository();
  } catch (error) {
    if (!(error instanceof GitRepositoryRequiredError)) throw error;
    throw new CliError({
      reason: 'missing_repository',
      message: `${error.message} Run it in a Git checkout, or give --repository.`,
      data: {},
      cause: error,
      next: [
        nextCommand([...argv, '--repository', '<REPOSITORY>']),
        nextCommand(['repos', 'list']),
      ],
    });
  }
}

function stringOption(
  command: CommandUnknownOpts,
  name: string,
): string | undefined {
  const value: unknown = command.getOptionValue(name);
  return typeof value === 'string' ? value : undefined;
}

function leaf<Args extends unknown[], Opts extends OptionValues>(
  spec: CommandSpec<Args, Opts>,
  context: ContextName,
  addContextOptions: (command: CommandUnknownOpts) => void,
  execute: (
    invocation: Invocation<Args, Opts>,
    command: CommandUnknownOpts,
  ) => Promise<void>,
): CommandNode {
  return {
    name: spec.name,
    summary: spec.summary,
    inMenu: true,
    attach(parent, run) {
      const command = spec.declare(
        new Command(spec.name).description(spec.summary),
      );
      addContextOptions(command);
      if (spec.consent !== 'ordinary') {
        command.option('-y, --yes', 'Confirm without a prompt');
      }
      owned(command, run);
      LEAVES.set(command, {
        consent: spec.consent,
        context,
        result: spec.result,
        isDefault: spec.isDefault === true,
      });
      command.action(async () => {
        const globals = run.globals();
        if (!globals.color) process.env.NO_COLOR = '1';
        const modes = resolveModes(globals);
        const prompts = new Prompts(modes.interactive, run.argv);
        const yes = command.getOptionValue('yes') === true;
        const { consent } = spec;
        await execute(
          {
            operands: command.processedArgs,
            options: command.opts(),
            modes,
            prompts,
            argv: run.argv,
            session:
              process.env.CLAUDE_CODE_SESSION_ID === ''
                ? undefined
                : process.env.CLAUDE_CODE_SESSION_ID,
            confirm: async (request) => {
              if (rank(request.tier) > rank(consent)) {
                throw new Error(
                  `${spec.name} declares ${consent} consent but asked for ${request.tier}.`,
                );
              }
              await prompts.confirm(request, yes);
            },
          },
          command,
        );
      });
      parent.addCommand(command, { isDefault: spec.isDefault === true });
    },
  };
}

const CONSENTS: readonly Consent[] = ['ordinary', 'destructive', 'severe'];

function rank(consent: Consent): number {
  return CONSENTS.indexOf(consent);
}

/** A command line of the old grammar and the path that replaced it. */
export type Renamed = Readonly<Record<string, readonly string[]>>;

/**
 * Runs the words of `argv` on the commands of `nodes`, and writes a failure
 * as its reason. A bare `agent-backlog` in a terminal asks for the command.
 */
export async function runProgram(
  program: {
    readonly commands: readonly CommandNode[];
    readonly renamed: Renamed;
    readonly helpText: string;
  },
  argv: readonly string[],
): Promise<void> {
  // The machine help is one JSON document, so the prose stays out of it.
  const root = rootCommand().addHelpText('after', () =>
    argv.includes('--json') ? '' : program.helpText,
  );
  root.helpCommand(
    'help [command]',
    'Help for a command; with --json, every command as data',
  );
  const run: Run = {
    argv,
    globals: () => root.opts(),
    renamed: program.renamed,
  };
  owned(root, run);
  for (const node of program.commands) node.attach(root, run);
  root.action(async () => {
    const modes = resolveModes(root.opts());
    const name = await new Prompts(modes.interactive, argv).command(
      program.commands
        .filter((node) => node.inMenu)
        .map((node) => ({ value: node.name, label: node.summary })),
    );
    await runProgram(program, [...argv, name]);
  });
  try {
    await root.parseAsync([...argv], { from: 'user' });
  } catch (error) {
    if (error instanceof HelpShown) return;
    // commander reads no option after an unknown one, so --json there is
    // still the caller's mode.
    const json = root.opts().json === true || argv.includes('--json');
    writeError(toCliError(error), resolveModes({ ...root.opts(), json }));
  }
}

/**
 * Makes the host own a command's output and exit: commander writes nothing
 * and never exits; each of its refusals becomes a usage error of the
 * registry, which the program writes. With --json, help is the machine help.
 */
function owned(command: CommandUnknownOpts, run: Run) {
  command
    .configureOutput({
      writeOut: (text) => {
        process.stdout.write(text);
      },
      writeErr: () => {},
      outputError: () => {},
    })
    .configureHelp({
      showGlobalOptions: true,
      formatHelp: (shown, helper) =>
        run.argv.includes('--json')
          ? `${JSON.stringify(machineHelp(shown), null, 2)}\n`
          : new Help().formatHelp(shown, helper),
    })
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

/** One command as `help --json` shows it. */
interface CommandHelp {
  readonly path: string;
  readonly summary: string;
  readonly operands: readonly {
    readonly name: string;
    readonly required: boolean;
    readonly description: string;
  }[];
  readonly options: readonly {
    readonly flags: string;
    readonly description: string;
  }[];
  readonly consent: Consent;
  readonly context: ContextName;
  readonly result: string;
}

/**
 * The help of a command as data (vercel.com/design/cli, "Machine help"): a
 * command gives its own, a group or the program every command under it.
 */
function machineHelp(
  command: CommandUnknownOpts,
): CommandHelp | { readonly commands: readonly CommandHelp[] } {
  const meta = LEAVES.get(command);
  if (meta !== undefined) return commandHelp(command, meta);
  return { commands: leavesUnder(command) };
}

function leavesUnder(command: CommandUnknownOpts): CommandHelp[] {
  return command.commands.flatMap((child) => {
    const meta = LEAVES.get(child);
    return meta === undefined ? leavesUnder(child) : [commandHelp(child, meta)];
  });
}

function commandHelp(command: CommandUnknownOpts, meta: LeafMeta): CommandHelp {
  const options = [];
  for (
    let current: CommandUnknownOpts | null = command;
    current !== null;
    current = current.parent
  ) {
    options.push(...current.options);
  }
  return {
    path: commandPath(command).join(' '),
    summary: command.description(),
    operands: command.registeredArguments.map((argument) => ({
      name: argument.name(),
      required: argument.required,
      description: argument.description,
    })),
    options: options.map(({ flags, description }) => ({ flags, description })),
    consent: meta.consent,
    context: meta.context,
    result: meta.result,
  };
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
      return unknownCommand(path, quoted, help, run.renamed);
    case 'commander.excessArguments': {
      const [word = ''] = command.args;
      // A command with subcommands that got another word: no such command.
      if (command.commands.length > 0) {
        return unknownCommand(path, word, help, run.renamed);
      }
      // A group's default command that got a word, as `repos move` runs
      // `repos list move`: no such command of the group. The group's first
      // word names the command when it was given, as in `repos list move`.
      const { parent } = command;
      if (
        parent !== null &&
        LEAVES.get(command)?.isDefault === true &&
        parent.args[0] !== command.name()
      ) {
        const groupPath = commandPath(parent);
        return unknownCommand(
          groupPath,
          word,
          nextCommand([...groupPath, '--help']),
          run.renamed,
        );
      }
      return invalidArguments(message);
    }
    case 'commander.missingArgument':
    case 'commander.help': {
      const placeholder = `<${quoted || 'command'}>`;
      return new CliError({
        reason: 'missing_value',
        message,
        data: { inputs: [placeholder] },
        next: [nextCommand([...run.argv, placeholder]), help],
      });
    }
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
  help: NextCommand,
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

/**
 * No such command. A word of the old grammar, such as `show`, is no alias:
 * it fails too, and names the command that replaced it.
 */
function unknownCommand(
  path: readonly string[],
  segment: string,
  help: NextCommand,
  renamed: Renamed,
): CliError {
  const replacement = renamed[[...path, segment].join(' ')];
  if (replacement === undefined) {
    return new CliError({
      reason: 'unknown_command',
      message: `Unknown command "${segment}".`,
      data: { segment },
      next: [help],
    });
  }
  const suggestion = replacement.join(' ');
  return new CliError({
    reason: 'unknown_command',
    message: `Unknown command "${[...path, segment].join(' ')}". It is now "agent-backlog ${suggestion}".`,
    data: { segment, suggestion },
    next: [nextCommand([...replacement, '--help'])],
  });
}

/** The words of a command after the bin: `repos relink`. */
function commandPath(command: CommandUnknownOpts): string[] {
  const path: string[] = [];
  for (
    let current = command;
    current.parent !== null;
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
export function openBacklog(access: 'read-write' | 'read-only'): {
  repository: Backlog;
  search: ItemSearch;
  views: BacklogViews;
} & Disposable {
  if (
    process.env.AGENT_BACKLOG_URL !== undefined &&
    process.env.AGENT_BACKLOG_URL !== ''
  ) {
    const remote = new RemoteBacklog(process.env.AGENT_BACKLOG_URL);
    return {
      repository: remote,
      search: remote.search,
      views: remote.views,
      [Symbol.dispose]() {},
    };
  }
  const directory = getBacklogDirectory();
  const store = new BacklogRepository(directory, {
    readOnly: access === 'read-only',
  });
  const search = new LocalSearch(directory, store);
  return {
    repository: store,
    search,
    views: new StoredViews(store, search),
    [Symbol.dispose]: () => store.close(),
  };
}
