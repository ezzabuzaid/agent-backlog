import {
  type ProgramCommand,
  ShellParser,
  ShellSyntaxError,
  type Word,
} from '@zukhruf/shell';

import type { BashCall } from './bash-calls.ts';

// Once per process: the eval compiles the installed sh-syntax main.wasm and keeps one parser.
const shell = await ShellParser.load();

/**
 * The kind of a backlog search: `search` by keywords (`list --search` before
 * #8815, `items list -q|--query` since), `similar` by meaning (`--similar`).
 */
export type Flag = 'search' | 'similar';

/** A search of the backlog. */
export type Search = { readonly query: string; readonly flag: Flag };

/**
 * What one `agent-backlog` call in a command line does, for the pairing, with
 * the Bash call of its command line: the calls of one line share its output.
 */
export type BacklogCall =
  | {
      readonly kind: 'search';
      readonly search: Search;
      readonly line: BashCall;
    }
  | { readonly kind: 'list' }
  | { readonly kind: 'pick'; readonly id: number; readonly line: BashCall };

/** A grammar of the agent-backlog CLI, as the transcripts hold its calls. */
interface Grammar {
  /**
   * The flags of a keyword or meaning search, by the list command that takes
   * them.
   */
  readonly searches: ReadonlyMap<string, readonly (readonly [string, Flag])[]>;
  /** Every command that takes the id of the item it acts on. */
  readonly picks: ReadonlySet<string>;
  /**
   * The command an agent-backlog call ran and the words after it. None when
   * the command is not known.
   */
  command(
    args: readonly Word[],
  ): { readonly name: string; readonly rest: readonly Word[] } | undefined;
}

/**
 * The grammar the transcripts before #8815 hold: the verb (`list`, `show`)
 * is the command.
 */
const VERB: Grammar = {
  searches: new Map([
    [
      'list',
      [
        ['--search', 'search'],
        ['--similar', 'similar'],
      ],
    ],
  ]),
  picks: new Set([
    'show',
    'update',
    'done',
    'reopen',
    'remove',
    'wait',
    'ask',
    'decide',
  ]),
  command(args) {
    const [first] = args;
    if (first?.kind !== 'known') return undefined;
    return { name: first.value, rest: args.slice(1) };
  },
};

/** The nouns of the noun-verb grammar; each runs its list verb when no verb follows. */
const NOUNS = new Set(['items', 'conditions', 'repos']);

/**
 * The noun-verb grammar since #8815: the noun and verb (`items list`) are the
 * command, and a noun with no verb, or with an option next, runs
 * `<noun> list`.
 */
const NOUN_VERB: Grammar = {
  searches: new Map([
    [
      'items list',
      [
        ['--query', 'search'],
        ['-q', 'search'],
        ['--similar', 'similar'],
      ],
    ],
  ]),
  // `conditions resolve` takes a condition id, as `met` did before #8815, so
  // it is no pick.
  picks: new Set([
    'items inspect',
    'items update',
    'items complete',
    'items reopen',
    'items delete',
    'conditions add',
  ]),
  command(args) {
    const [first, second] = args;
    if (first?.kind !== 'known') return undefined;
    if (
      second === undefined ||
      (second.kind === 'known' && second.value.startsWith('-'))
    )
      return { name: `${first.value} list`, rest: args.slice(1) };
    if (second.kind !== 'known') return undefined;
    return { name: `${first.value} ${second.value}`, rest: args.slice(2) };
  },
};

/** Every backlog call of the command lines, in the order they ran. */
export async function backlogCalls(
  calls: readonly BashCall[],
): Promise<BacklogCall[]> {
  const found: BacklogCall[] = [];
  for (const line of calls) {
    if (!line.command.includes('agent-backlog')) continue;
    for (const command of await backlogCommands(line.command)) {
      const call = backlogCall(command, line);
      if (call) found.push(call);
    }
  }
  return found;
}

/**
 * The commands of a Bash line that run agent-backlog, behind any wrapper such
 * as npx, as the shell runs them; the ones before a script the shell cannot
 * parse when one is met.
 */
async function backlogCommands(line: string): Promise<ProgramCommand[]> {
  const commands: ProgramCommand[] = [];
  try {
    // A transcript was recorded on a machine whose home and environment the eval does not know.
    for await (const item of shell.parse(line, 'bash').walk({
      cwd: null,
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
 * The backlog call of one agent-backlog command, in the Bash call of its
 * command line, read in the grammar its first word belongs to.
 */
function backlogCall(
  { args }: ProgramCommand,
  line: BashCall,
): BacklogCall | undefined {
  const [first] = args;
  if (first?.kind !== 'known') return undefined;
  const grammar = NOUNS.has(first.value) ? NOUN_VERB : VERB;
  const called = grammar.command(args);
  if (!called) return undefined;
  const { name, rest } = called;
  const searches = grammar.searches.get(name);
  if (searches) {
    for (const [option, flag] of searches) {
      const query = flagValue(rest, option)?.trim();
      if (query) return { kind: 'search', search: { query, flag }, line };
    }
    // A search whose query holds a variable is a list call of unknown text.
    return { kind: 'list' };
  }
  const [target] = rest;
  if (grammar.picks.has(name) && target?.kind === 'known') {
    const id = target.value.replace(/^#/, '');
    if (/^\d+$/.test(id)) return { kind: 'pick', id: Number(id), line };
  }
  return undefined;
}

/**
 * The value of `--flag <value>` or `--flag=<value>` among the words; none when
 * the flag is missing or its value holds an expansion the transcript does not
 * know.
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
