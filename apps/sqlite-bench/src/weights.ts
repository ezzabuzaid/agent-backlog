import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
} from '@zukhruf/shell';
import { formatISO, subDays } from 'date-fns';

import { COMMANDS, type Command } from './commands.ts';

const DAYS = 14;

// Once per process: the bench compiles sh-syntax's main.wasm and keeps one parser.
const shell = new ShellParser(
  await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve('sh-syntax/main.wasm'))),
  ),
);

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
      environment: new Map(),
    })) {
      if (item.kind === 'program' && item.name === 'agent-backlog')
        commands.push(item);
    }
  } catch (error) {
    if (!(error instanceof ShellSyntaxError)) throw error;
  }
  return commands;
}

/** The subcommand of one agent-backlog command, if the bench counts it. */
function subcommandOf({
  args,
}: ProgramCommand): Command | Uncaptured | undefined {
  const [command, ...rest] = args;
  if (command?.kind !== 'known') return undefined;
  if (command.value === 'list') {
    const has = (flag: string) =>
      rest.some((word) => {
        const written = word.kind === 'known' ? word.value : word.text;
        return written === flag || written.startsWith(`${flag}=`);
      });
    if (has('--search')) return 'list --search';
    if (has('--similar')) return 'list --similar';
    return 'list';
  }
  return COMMANDS.find((known) => known === command.value);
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
