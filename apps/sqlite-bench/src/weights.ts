import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import {
  ClaudeCodeStore,
  SessionReadError,
  type Trajectory,
} from '@deepagents/trajectory';
import { formatISO, subDays } from 'date-fns';
// The deep import skips index.d.ts, which retypes Array#join for the program.
import parse from 'shell-quote/parse.js';

import { COMMANDS, type Command } from './commands.ts';

const DAYS = 14;

/** A list call the capture leaves out: --similar asks the embedding model. */
type Uncaptured = 'list --similar';

/** What a shell expansion turns into: its value is unknown in a transcript. */
const UNKNOWN = '\u0000';

/**
 * Copied from apps/eval/src/build/agent-searches.ts simpleCommands: the simple commands of
 * a command line, each as its words; control operators split them and a
 * comment ends the line. Mirror a fix of either copy in the other.
 */
function simpleCommands(line: string): string[][] {
  const commands: string[][] = [[]];
  for (const entry of parse(line, () => UNKNOWN)) {
    if (typeof entry === 'string') commands.at(-1)?.push(entry);
    else if ('comment' in entry) break;
    else if (entry.op === 'glob') commands.at(-1)?.push(entry.pattern);
    else commands.push([]);
  }
  return commands.filter((words) => words.length > 0);
}

/**
 * Copied from apps/eval/src/build/agent-searches.ts parsed: the simple commands of a line,
 * or none when shell-quote rejects one of its `${…}` expansions.
 */
function parsed(line: string): string[][] {
  try {
    return simpleCommands(line);
  } catch (error) {
    if (Error.isError(error) && error.message.startsWith('Bad substitution'))
      return [];
    throw error;
  }
}

/** The subcommand of one simple command that runs agent-backlog, if any. */
function subcommandOf(
  words: readonly string[],
): Command | Uncaptured | undefined {
  const at = words.findIndex((word) => basename(word) === 'agent-backlog');
  if (at === -1) return undefined;
  const [command, ...rest] = words.slice(at + 1);
  if (command === 'list') {
    const has = (flag: string) =>
      rest.some((word) => word === flag || word.startsWith(`${flag}=`));
    if (has('--search')) return 'list --search';
    if (has('--similar')) return 'list --similar';
    return 'list';
  }
  return COMMANDS.find((known) => known === command);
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
      for (const words of parsed(line)) {
        const command = subcommandOf(words);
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
