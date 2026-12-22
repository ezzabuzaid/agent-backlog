import {
  type ProgramCommand,
  type ShellLine,
  ShellParser,
  ShellSyntaxError,
  type Word,
} from '@zukhruf/shell';

// Loading compiles the parser's wasm, so it runs once per process.
const shell = await ShellParser.load();

/** `search` matches keywords, `similar` matches meaning. */
type Flag = 'search' | 'similar';

export type BacklogCall =
  | {
      readonly kind: 'search';
      readonly search: { readonly query: string; readonly flag: Flag };
    }
  | { readonly kind: 'list' }
  | { readonly kind: 'pick'; readonly id: number }
  | { readonly kind: 'create' };

interface Grammar {
  readonly searches: ReadonlyMap<string, readonly (readonly [string, Flag])[]>;
  readonly picks: ReadonlySet<string>;
  readonly create: string;
  command(
    args: readonly Word[],
  ): { readonly name: string; readonly rest: readonly Word[] } | undefined;
}

/**
 * The verb CLI took these before its command: its node:util parseArgs booleans
 * (help ends the run instead), then its commander globals (b013249).
 */
const VERB_GLOBALS = new Set([
  '--json',
  '--all-repos',
  '--yes',
  '-y',
  '--non-interactive',
]);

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
  create: 'add',
  command(args) {
    const [first, ...rest] = afterGlobals(args, VERB_GLOBALS);
    if (first?.kind !== 'known') return undefined;
    return { name: first.value, rest };
  },
};

const NOUNS = new Set(['items', 'conditions', 'repos']);

/**
 * The boolean options of rootCommand in apps/cli, which commander takes before
 * the noun and between noun and verb; -v and --help end the run instead.
 */
const NOUN_GLOBALS = new Set(['--json', '--non-interactive', '--no-color']);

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
  create: 'items create',
  command(args) {
    const [noun, ...afterNoun] = afterGlobals(args, NOUN_GLOBALS);
    if (noun?.kind !== 'known') return undefined;
    const fromVerb = afterGlobals(afterNoun, NOUN_GLOBALS);
    const [verb] = fromVerb;
    if (
      verb === undefined ||
      (verb.kind === 'known' && verb.value.startsWith('-'))
    )
      return { name: `${noun.value} list`, rest: fromVerb };
    if (verb.kind !== 'known') return undefined;
    return { name: `${noun.value} ${verb.value}`, rest: fromVerb.slice(1) };
  },
};

/** The agent-backlog calls of a Bash command line, in the order it runs them. */
export async function backlogCalls(line: string): Promise<BacklogCall[]> {
  return (await backlogCommands(line)).flatMap(
    (command) => backlogCall(command) ?? [],
  );
}

async function backlogCommands(line: string): Promise<ProgramCommand[]> {
  const commands: ProgramCommand[] = [];
  const parsed = shellLine(line);
  if (parsed === undefined) return commands;
  try {
    // The eval does not know the environment of the machine that recorded the
    // line. `unset`, since under `unknown` any program may be an exported
    // function that sets the line's own variables.
    for await (const item of parsed.walk({
      cwd: null,
      environment: { variables: new Map(), rest: 'unset' },
    })) {
      if (item.kind === 'program' && item.name === 'agent-backlog')
        commands.push(item);
    }
  } catch (error) {
    // A script inside the line (`bash -c '…'`) does not parse: the commands before it ran.
    if (!(error instanceof ShellSyntaxError)) throw error;
  }
  return commands;
}

/** Bash first, then zsh, the Mac's login shell; none when neither parses the line. */
function shellLine(line: string): ShellLine | undefined {
  for (const variant of ['bash', 'zsh'] as const) {
    try {
      return shell.parse(line, variant);
    } catch (error) {
      if (!(error instanceof ShellSyntaxError)) throw error;
    }
  }
  return undefined;
}

function backlogCall({ args }: ProgramCommand): BacklogCall | undefined {
  const [first] = afterGlobals(args, NOUN_GLOBALS);
  const grammar =
    first?.kind === 'known' && NOUNS.has(first.value) ? NOUN_VERB : VERB;
  const called = grammar.command(args);
  if (!called) return undefined;
  const { name, rest } = called;
  const searches = grammar.searches.get(name);
  if (searches) {
    for (const [option, flag] of searches) {
      const query = flagValue(rest, option)?.trim();
      if (query) return { kind: 'search', search: { query, flag } };
    }
    // A search whose query holds a variable is a list call of unknown text.
    return { kind: 'list' };
  }
  if (name === grammar.create) return { kind: 'create' };
  const [target] = rest;
  if (grammar.picks.has(name) && target?.kind === 'known') {
    const id = target.value.replace(/^#/, '');
    if (/^\d+$/.test(id)) return { kind: 'pick', id: Number(id) };
  }
  return undefined;
}

function afterGlobals(
  words: readonly Word[],
  globals: ReadonlySet<string>,
): readonly Word[] {
  const start = words.findIndex(
    (word) => word.kind !== 'known' || !globals.has(word.value),
  );
  return start === -1 ? [] : words.slice(start);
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
