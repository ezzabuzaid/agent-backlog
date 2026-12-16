import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import {
  ClaudeCodeStore,
  SessionReadError,
  type Trajectory,
} from '@deepagents/trajectory';
import {
  type ProgramCommand,
  ShellParser,
  ShellSyntaxError,
  type Word,
} from '@zukhruf/shell';
import { formatISO, subDays } from 'date-fns';

import { COMMANDS, type Command } from './commands.ts';

const DAYS = 14;

// Once per process: the bench compiles the installed sh-syntax main.wasm and keeps one parser.
const shell = await ShellParser.load();

/** A list call the capture leaves out: --similar asks the embedding model. */
type Uncaptured = 'list --similar';

/**
 * The commands of a Bash line that run agent-backlog, behind any wrapper such
 * as npx, as the shell runs them; the ones before a script the shell cannot
 * parse when one is met. Copied from apps/eval/dataset/src/agent-searches.ts
 * (docs/copied-code.md C12); mirror a fix of either copy in the other.
 */
function backlogCommands(line: string): ProgramCommand[] {
  const commands: ProgramCommand[] = [];
  try {
    // A transcript was recorded on a machine whose home and environment the bench does not know.
    for (const item of shell.parse(line, 'bash').walk({
      cwd: null,
      home: null,
      environment: { variables: new Map(), rest: 'unknown' },
    })) {
      if (item.kind === 'program' && item.name === 'agent-backlog')
        commands.push(item);
    }
  } catch (error) {
    if (!(error instanceof ShellSyntaxError)) throw error;
  }
  return commands;
}

/**
 * The bench's command for each command of the noun-verb grammar (#8815) that
 * runs one; the commands before it keep their names.
 */
const RENAMED = new Map<string, Command>([
  ['items inspect', 'show'],
  ['items create', 'add'],
  ['items update', 'update'],
  ['items complete', 'done'],
]);

/** The subcommand of one agent-backlog command, if the bench counts it. */
function subcommandOf({
  args,
}: ProgramCommand): Command | Uncaptured | undefined {
  const called = commandOf(args);
  if (!called) return undefined;
  const { name, rest } = called;
  const has = (flag: string) =>
    rest.some((word) => {
      const written = word.kind === 'known' ? word.value : word.text;
      return written === flag || written.startsWith(`${flag}=`);
    });
  switch (name) {
    case 'list':
      if (has('--search')) return 'list --search';
      if (has('--similar')) return 'list --similar';
      return 'list';
    case 'items list':
      if (has('--query') || has('-q')) return 'list --search';
      if (has('--similar')) return 'list --similar';
      return 'list';
    case 'conditions list':
      return flagValue(rest, '--kind') === 'decision' ? 'decisions' : undefined;
  }
  return RENAMED.get(name) ?? COMMANDS.find((known) => known === name);
}

/** The nouns of the noun-verb grammar; each runs its list verb when no verb follows. */
const NOUNS = new Set(['items', 'conditions', 'repos']);

/**
 * The command an agent-backlog call ran and the words after it: the verb of
 * the grammar before #8815 (`list`, `show`), or the noun and verb of its
 * noun-verb grammar (`items list`), where a noun with no verb, or with an
 * option next, runs `<noun> list`. None when the command is not known.
 * Copied from apps/eval/dataset/src/agent-searches.ts (docs/copied-code.md
 * C12); mirror a fix of either copy in the other.
 */
function commandOf(
  args: readonly Word[],
): { readonly name: string; readonly rest: readonly Word[] } | undefined {
  const [first, second] = args;
  if (first?.kind !== 'known') return undefined;
  if (!NOUNS.has(first.value))
    return { name: first.value, rest: args.slice(1) };
  if (
    second === undefined ||
    (second.kind === 'known' && second.value.startsWith('-'))
  )
    return { name: `${first.value} list`, rest: args.slice(1) };
  if (second.kind !== 'known') return undefined;
  return { name: `${first.value} ${second.value}`, rest: args.slice(2) };
}

/**
 * The value of `--flag <value>` or `--flag=<value>` among the words; none when
 * the flag is missing or its value holds an expansion the transcript does not
 * know. Copied from apps/eval/dataset/src/agent-searches.ts (docs/copied-code.md
 * C12); mirror a fix of either copy in the other.
 */
function flagValue(words: readonly Word[], flag: string): string | undefined {
  for (const [index, word] of words.entries()) {
    if (word.kind === 'unknown') {
      if (word.text.startsWith(`${flag}=`)) return undefined;
      continue;
    }
    if (word.value === flag) {
      const value = words[index + 1];
      return value?.kind === 'known' ? value.value : undefined;
    }
    if (word.value.startsWith(`${flag}=`))
      return word.value.slice(flag.length + 1);
  }
  return undefined;
}

/** The Bash command lines of an agent's steps since the day. */
function bashCommands(trajectory: Trajectory, since: Date): string[] {
  return [trajectory, ...(trajectory.subagent_trajectories ?? [])].flatMap(
    ({ steps }) =>
      steps.flatMap((step) => {
        if (step.source !== 'agent') return [];
        if (step.timestamp && new Date(step.timestamp) < since) return [];
        return (step.tool_calls ?? []).flatMap((call) => {
          const { command } = call.arguments;
          return call.function_name === 'Bash' && typeof command === 'string'
            ? [command]
            : [];
        });
      }),
  );
}

const { values } = parseArgs({
  options: {
    out: { type: 'string', default: 'out' },
    claude: { type: 'string', default: join(homedir(), '.claude') },
  },
});

const today = new Date();
const since = subDays(today, DAYS);
const store = new ClaudeCodeStore({ root: values.claude });
const counts = new Map<Command | Uncaptured, number>([
  ...COMMANDS.map((command) => [command, 0] as const),
  ['list --similar', 0],
]);
const unreadable: string[] = [];
for await (const { session } of store.sessions({ since })) {
  try {
    const { trajectory } = await store.adapter.read(session, {
      subagents: true,
    });
    for (const line of bashCommands(trajectory, since)) {
      if (!line.includes('agent-backlog')) continue;
      for (const backlog of backlogCommands(line)) {
        const command = subcommandOf(backlog);
        if (command !== undefined) {
          counts.set(command, (counts.get(command) ?? 0) + 1);
        }
      }
    }
  } catch (error) {
    if (!(error instanceof SessionReadError)) throw error;
    unreadable.push(error.message);
  }
}

const out = resolve(values.out);
await mkdir(out, { recursive: true });
const weights = {
  date: formatISO(today, { representation: 'date' }),
  since: since.toISOString(),
  days: DAYS,
  unreadableTranscripts: unreadable.length,
  counts: Object.fromEntries(counts),
};
await writeFile(
  join(out, 'weights.json'),
  `${JSON.stringify(weights, null, 2)}\n`,
);
console.log(weights);
