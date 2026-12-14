import { hash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

import {
  ClaudeCodeStore,
  SessionReadError,
  type Trajectory,
} from '@deepagents/trajectory';
import { subDays } from 'date-fns';
// The deep import skips index.d.ts, which retypes Array#join for the program.
import parse from 'shell-quote/parse.js';

import type { Item, Pair } from './backlog.ts';

/** The flag a backlog search ran with. */
export type Flag = 'search' | 'similar';

/** A search of an agent and the item it then opened, changed or closed. */
export type SearchPair = Pair & { readonly flag: Flag };

/**
 * The searches agents ran in the Claude Code transcripts of the last days:
 * `agent-backlog list --search|--similar <query>`, each paired with the item
 * the agent then picked.
 */
export class AgentSearches {
  readonly #days: number;

  constructor(days: number) {
    this.#days = days;
  }

  /**
   * One pair for each distinct search and picked item, by query id. A pair
   * whose item the items do not hold, such as a removed one, is dropped.
   */
  async pairs(
    items: readonly Item[],
  ): Promise<{ readonly pairs: SearchPair[]; readonly dropped: number }> {
    const ids = new Set(items.map(({ id }) => id));
    const distinct = new Map<string, SearchPair>();
    for (const { query, flag, id } of await this.#lookups()) {
      // The query id stays the same from build to build, so a judgment of a
      // pair keeps its query.
      const queryId = `lookup-${hash('sha256', JSON.stringify([query, id])).slice(0, 12)}`;
      // A search run with both flags counts as 'search'.
      if (distinct.get(queryId)?.flag === 'search') continue;
      distinct.set(queryId, { queryId, query, answer: id, flag });
    }
    const kept = [...distinct.values()].filter(({ answer }) => ids.has(answer));
    return {
      // The transcripts come in no fixed order. Sorted, the same searches
      // write the same bytes.
      pairs: kept.toSorted((a, b) => byteOrder(a.queryId, b.queryId)),
      dropped: distinct.size - kept.length,
    };
  }

  async #lookups(): Promise<Lookup[]> {
    const store = new ClaudeCodeStore({ root: join(homedir(), '.claude') });
    const since = subDays(new Date(), this.#days);
    const found: Lookup[] = [];
    let unreadable = 0;
    for await (const { session } of store.sessions({ since })) {
      try {
        const { trajectory } = await store.adapter.read(session, {
          subagents: true,
        });
        for (const commands of bashTranscripts(trajectory))
          found.push(...lookups(commands));
      } catch (error) {
        if (!(error instanceof SessionReadError)) throw error;
        unreadable += 1;
      }
    }
    if (unreadable > 0)
      console.warn(`${unreadable} transcripts could not be read`);
    return found;
  }
}

/** A search of the backlog. */
type Search = { readonly query: string; readonly flag: Flag };

/** A search, and the item the agent then opened, changed or closed. */
type Lookup = Search & { readonly id: number };

/** What one `agent-backlog` call in a command line does, for the pairing. */
type BacklogCall =
  | { readonly kind: 'search'; readonly search: Search }
  | { readonly kind: 'list' }
  | { readonly kind: 'pick'; readonly id: number };

// Every command that takes the id of the item it acts on; met takes a
// condition id, so it is no pick.
const PICKS = new Set([
  'show',
  'update',
  'done',
  'reopen',
  'remove',
  'wait',
  'ask',
  'decide',
]);

/** What a shell expansion turns into: its value is unknown in a transcript. */
const UNKNOWN = '\u0000';

/**
 * The Bash command lines of each transcript, main and subagent, in order:
 * every call that has its result, as the housekeeping skill's
 * lib/session.mjs toolCalls walks them.
 */
function bashTranscripts(trajectory: Trajectory): string[][] {
  return [trajectory, ...(trajectory.subagent_trajectories ?? [])].map(
    ({ steps }) => steps.flatMap(answeredBashCommands),
  );
}

/** The Bash commands of an agent step whose call has its result. */
function answeredBashCommands(step: Trajectory['steps'][number]): string[] {
  if (step.source !== 'agent') return [];
  return (step.tool_calls ?? []).flatMap((call) => {
    const { command } = call.arguments;
    const answered = step.observation?.results.some(
      (result) => result.source_call_id === call.tool_call_id,
    );
    if (call.function_name !== 'Bash' || typeof command !== 'string') return [];
    return answered ? [command] : [];
  });
}

/**
 * The lookups among the Bash command lines of one transcript, in order: a
 * search is paired with the first pick of an item id (`show`, `update`,
 * `done`, `reopen`, `remove`, `wait`, `ask` or `decide <id>`) that runs after
 * it and before the next `agent-backlog list`. A search no such call
 * follows gives none.
 */
function lookups(commands: readonly string[]): Lookup[] {
  const found: Lookup[] = [];
  let open: Search | undefined;
  for (const call of backlogCalls(commands)) {
    if (call.kind === 'search') open = call.search;
    else if (call.kind === 'list') open = undefined;
    else if (open) {
      found.push({ ...open, id: call.id });
      open = undefined;
    }
  }
  return found;
}

/** Every backlog call of the command lines, in the order they ran. */
function backlogCalls(commands: readonly string[]): BacklogCall[] {
  return commands
    .filter((line) => line.includes('agent-backlog'))
    .flatMap((line) =>
      parsed(line).flatMap((words) => {
        const call = backlogCall(words);
        return call ? [call] : [];
      }),
    );
}

/**
 * The simple commands of a line, or none when shell-quote rejects one of
 * its `${…}` expansions (it throws a plain Error, known by its message).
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

/**
 * The simple commands of a command line, each as its words: control
 * operators (`&&`, `;`, `|`, redirections) split them and a comment ends the
 * line. Each variable becomes UNKNOWN.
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

/** The backlog call of one simple command, if it runs agent-backlog. */
function backlogCall(words: readonly string[]): BacklogCall | undefined {
  const at = words.findIndex((word) => basename(word) === 'agent-backlog');
  if (at === -1) return undefined;
  const [command, target] = words.slice(at + 1);
  if (command === 'list') {
    const args = words.slice(at + 2);
    for (const flag of ['search', 'similar'] as const) {
      const query = flagValue(args, `--${flag}`)?.trim();
      if (query && !query.includes(UNKNOWN))
        return { kind: 'search', search: { query, flag } };
    }
    // A search whose query holds a variable is a list call of unknown text.
    return { kind: 'list' };
  }
  if (command !== undefined && PICKS.has(command)) {
    const id = target?.replace(/^#/, '');
    if (id !== undefined && /^\d+$/.test(id))
      return { kind: 'pick', id: Number(id) };
  }
  return undefined;
}

/** The value of `--flag <value>` or `--flag=<value>` among the words. */
function flagValue(words: readonly string[], flag: string): string | undefined {
  for (const [index, word] of words.entries()) {
    if (word === flag) return words[index + 1];
    if (word.startsWith(`${flag}=`)) return word.slice(flag.length + 1);
  }
  return undefined;
}

function byteOrder(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
