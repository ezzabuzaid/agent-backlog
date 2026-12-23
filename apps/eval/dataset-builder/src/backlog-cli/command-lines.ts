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

export interface Search {
  readonly query: string;
  readonly flag: Flag;
}

/** The one command of a CLI that searches: its list of items. */
interface Grammar {
  readonly searches: readonly (readonly [string, Flag])[];
  /** The words after the list command; none when `args` run another command. */
  listOptions(args: readonly Word[]): readonly Word[] | undefined;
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
  searches: [
    ['--search', 'search'],
    ['--similar', 'similar'],
  ],
  listOptions(args) {
    const [verb, ...rest] = afterGlobals(args, VERB_GLOBALS);
    return verb?.kind === 'known' && verb.value === 'list' ? rest : undefined;
  },
};

/**
 * The boolean options of rootCommand in apps/cli, which commander takes before
 * the noun and between noun and verb; -v and --help end the run instead.
 */
const NOUN_GLOBALS = new Set(['--json', '--non-interactive', '--no-color']);

/** The noun with no verb, or with an option next, runs `items list`. */
const NOUN_VERB: Grammar = {
  searches: [
    ['--query', 'search'],
    ['-q', 'search'],
    ['--similar', 'similar'],
  ],
  listOptions(args) {
    const [, ...afterNoun] = afterGlobals(args, NOUN_GLOBALS);
    const fromVerb = afterGlobals(afterNoun, NOUN_GLOBALS);
    const [verb, ...rest] = fromVerb;
    if (verb?.kind !== 'known') return undefined;
    if (verb.value.startsWith('-')) return fromVerb;
    return verb.value === 'list' ? rest : undefined;
  },
};

/** The agent-backlog searches of a Bash command line, in the order it runs them. */
export async function backlogSearches(line: string): Promise<Search[]> {
  return (await backlogCommands(line)).flatMap(
    (command) => backlogSearch(command) ?? [],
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

/** None for a search whose query holds an expansion that the line does not set. */
function backlogSearch({ args }: ProgramCommand): Search | undefined {
  const [first] = afterGlobals(args, NOUN_GLOBALS);
  const grammar =
    first?.kind === 'known' && first.value === 'items' ? NOUN_VERB : VERB;
  const options = grammar.listOptions(args);
  if (!options) return undefined;
  for (const [option, flag] of grammar.searches) {
    const query = flagValue(options, option)?.trim();
    if (query) return { query, flag };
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
