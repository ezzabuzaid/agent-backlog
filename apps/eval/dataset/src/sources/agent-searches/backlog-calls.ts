import {
  type ProgramCommand,
  ShellParser,
  ShellSyntaxError,
  type Word,
} from '@zukhruf/shell';

import type { BashCall } from './bash-calls.ts';

// Loading compiles the parser's wasm, so it runs once per process.
const shell = await ShellParser.load();

/** `search` matches keywords, `similar` matches meaning. */
export type Flag = 'search' | 'similar';

export type Search = { readonly query: string; readonly flag: Flag };

/** The calls of one command line share its output, so each keeps its line. */
export type BacklogCall =
  | {
      readonly kind: 'search';
      readonly search: Search;
      readonly line: BashCall;
    }
  | { readonly kind: 'list' }
  | { readonly kind: 'pick'; readonly id: number; readonly line: BashCall };

interface Grammar {
  readonly searches: ReadonlyMap<string, readonly (readonly [string, Flag])[]>;
  readonly picks: ReadonlySet<string>;
  command(
    args: readonly Word[],
  ): { readonly name: string; readonly rest: readonly Word[] } | undefined;
}

/** The older CLI, which older transcripts hold: the verb is the command. */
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

const NOUNS = new Set(['items', 'conditions', 'repos']);

/** A noun with no verb, or with an option next, runs `<noun> list`. */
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
  // `conditions resolve` takes a condition id, not an item id, so it is no pick.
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

/** Keeps the commands found before a script the shell cannot parse. */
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

/** None when the flag's value holds an expansion the transcript does not know. */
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
