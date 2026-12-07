import { basename } from 'node:path';

// The deep import skips index.d.ts, which retypes Array#join for the program.
import parse from 'shell-quote/parse.js';

/** The flag a backlog search ran with. */
export type Origin = 'search' | 'similar';

/** A search of the backlog: `agent-backlog list --search|--similar <query>`. */
export type Search = { readonly query: string; readonly origin: Origin };

/** A search, and the item the agent then opened, changed or closed. */
export type Lookup = Search & { readonly id: number };

/** What one `agent-backlog` call in a command line does, for the pairing. */
type BacklogCall =
  | { readonly kind: 'search'; readonly search: Search }
  | { readonly kind: 'list' }
  | { readonly kind: 'pick'; readonly id: number };

const PICKS = new Set(['show', 'update', 'done']);

/** What a shell expansion turns into: its value is unknown in a transcript. */
const UNKNOWN = '\u0000';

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

/** The value of `--flag <value>` or `--flag=<value>` among the words. */
function flagValue(words: readonly string[], flag: string): string | undefined {
  for (const [index, word] of words.entries()) {
    if (word === flag) return words[index + 1];
    if (word.startsWith(`${flag}=`)) return word.slice(flag.length + 1);
  }
  return undefined;
}

/** The backlog call of one simple command, if it runs agent-backlog. */
function backlogCall(words: readonly string[]): BacklogCall | undefined {
  const at = words.findIndex((word) => basename(word) === 'agent-backlog');
  if (at === -1) return undefined;
  const [command, target] = words.slice(at + 1);
  if (command === 'list') {
    const args = words.slice(at + 2);
    for (const origin of ['search', 'similar'] as const) {
      const query = flagValue(args, `--${origin}`)?.trim();
      if (query && !query.includes(UNKNOWN))
        return { kind: 'search', search: { query, origin } };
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

/** Every search among the Bash command lines of one transcript, in order. */
export function searches(commands: readonly string[]): Search[] {
  return backlogCalls(commands).flatMap((call) =>
    call.kind === 'search' ? [call.search] : [],
  );
}

/**
 * The lookups among the Bash command lines of one transcript, in order: a
 * search is paired with the first `show`, `update` or `done <id>` that runs
 * after it and before the next `agent-backlog list`. A search no such call
 * follows gives none.
 */
export function lookups(commands: readonly string[]): Lookup[] {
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
