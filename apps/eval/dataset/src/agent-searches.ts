import { hash } from 'node:crypto';
import { homedir } from 'node:os';

import {
  ClaudeCodeStore,
  type ObservationResult,
  SessionReadError,
  type Trajectory,
  claudeCodeRoot,
} from '@deepagents/trajectory';
import {
  type ProgramCommand,
  ShellParser,
  ShellSyntaxError,
  type Word,
} from '@zukhruf/shell';
import { subDays } from 'date-fns';

import type { Item, Pair } from './backlog.ts';

// Once per process: the eval compiles the installed sh-syntax main.wasm and keeps one parser.
const shell = await ShellParser.load();

/**
 * The kind of a backlog search: `search` by keywords (`list --search` before
 * #8815, `items list -q|--query` since), `similar` by meaning (`--similar`).
 */
export type Flag = 'search' | 'similar';

/**
 * When and in which session an agent ran a search: the ISO time of the agent
 * step that ran it and the Claude Code session that agent-backlog's
 * item_events record (a subagent's search names its main session).
 */
export type SearchContext = {
  readonly at: string;
  readonly session: string;
};

/**
 * A search of an agent and the item it then opened, changed or closed, with
 * the context of its earliest search that showed the item.
 */
export type SearchPair = Pair & SearchContext & { readonly flag: Flag };

/**
 * The searches agents ran in the Claude Code transcripts of the last days:
 * `agent-backlog items list -q|--query|--similar <query>` and, before #8815,
 * `agent-backlog list --search|--similar <query>`, each paired with the item
 * the agent then picked from its printed list. A pick of an item the search
 * did not print tells nothing of the query: the agent found it some other
 * way, as a click log counts only a click on a shown result.
 */
export class AgentSearches {
  readonly #days: number;

  constructor(days: number) {
    this.#days = days;
  }

  /**
   * One pair for each distinct search and picked item, by query id, when one
   * of its searches showed the item. A pair whose item the items do not hold,
   * such as a removed one, is dropped. The query ids that give no pair stay
   * known by why, so a split built before can tell them from the ones no
   * transcript rebuilds any more: `dropped`, shown but of a lacking item;
   * `unshown`, whose search's output lacked the item; `sameLine`, picked in
   * the search's own command line and never shown. The three are disjoint.
   */
  async pairs(items: readonly Item[]): Promise<{
    readonly pairs: SearchPair[];
    readonly dropped: ReadonlySet<string>;
    readonly unshown: ReadonlySet<string>;
    readonly sameLine: ReadonlySet<string>;
  }> {
    const ids = new Set(items.map(({ id }) => id));
    const distinct = new Map<string, SearchPair>();
    const unseen = { unshown: new Set<string>(), sameLine: new Set<string>() };
    for (const { query, flag, id, seen, ...context } of await this.#lookups()) {
      // The query id stays the same from build to build, so a judgment of a
      // pair keeps its query.
      const queryId = `lookup-${hash('sha256', JSON.stringify([query, id])).slice(0, 12)}`;
      if (seen !== 'shown') {
        unseen[seen].add(queryId);
        continue;
      }
      const known = distinct.get(queryId);
      const earliest =
        known && Date.parse(known.at) <= Date.parse(context.at)
          ? known
          : context;
      distinct.set(queryId, {
        queryId,
        query,
        answer: id,
        // A search run with both flags counts as 'search'.
        flag: known?.flag === 'search' ? 'search' : flag,
        at: earliest.at,
        session: earliest.session,
      });
    }
    const kept = [...distinct.values()].filter(({ answer }) => ids.has(answer));
    return {
      // The transcripts come in no fixed order. Sorted, the same searches
      // write the same bytes.
      pairs: kept.toSorted((a, b) => byteOrder(a.queryId, b.queryId)),
      dropped: new Set(distinct.keys()).difference(
        new Set(kept.map(({ queryId }) => queryId)),
      ),
      unshown: unseen.unshown.difference(distinct),
      sameLine: unseen.sameLine.difference(distinct).difference(unseen.unshown),
    };
  }

  async #lookups(): Promise<(Lookup & SearchContext)[]> {
    const store = new ClaudeCodeStore({
      root: claudeCodeRoot({ ...process.env, HOME: homedir() }),
    });
    const since = subDays(new Date(), this.#days);
    const found: (Lookup & SearchContext)[] = [];
    let unreadable = 0;
    // The listing's id is the transcript's Claude Code session id, the
    // CLAUDE_CODE_SESSION_ID that agent-backlog records in item_events; a
    // subagent's Bash runs with its main session's.
    for await (const { session, id } of store.sessions({ since })) {
      try {
        const { trajectory } = await store.adapter.read(session, {
          subagents: true,
        });
        for (const calls of bashTranscripts(trajectory))
          for (const lookup of await lookups(calls))
            found.push({ ...lookup, session: id });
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

/**
 * A search, the item the agent then opened, changed or closed, and whether
 * the agent saw the item in the search's printed list.
 */
type Lookup = Search & {
  readonly id: number;
  readonly seen: 'shown' | 'unshown' | 'sameLine';
  /** The ISO time of the agent step that ran the search. */
  readonly at: string;
};

/**
 * A Bash command line, the text its call gave back, and the ISO time of the
 * agent step that ran it. Every call of one step, an assistant message, shares
 * the step's time, the time of its first entry: an event that an earlier call
 * of the same message wrote can fall after it, so a signal can miss it, but
 * none falls before it that ran after.
 */
type BashCall = {
  readonly command: string;
  readonly output: string;
  readonly at: string;
};

/**
 * What one `agent-backlog` call in a command line does, for the pairing, with
 * the Bash call of its command line: the calls of one line share its output.
 */
type BacklogCall =
  | {
      readonly kind: 'search';
      readonly search: Search;
      readonly line: BashCall;
    }
  | { readonly kind: 'list' }
  | { readonly kind: 'pick'; readonly id: number; readonly line: BashCall };

/**
 * Every command that takes the id of the item it acts on, in the grammar the
 * transcripts before #8815 hold and in its noun-verb grammar; `met` and
 * `conditions resolve` take a condition id, so they are no pick.
 */
const PICKS = new Set([
  'show',
  'update',
  'done',
  'reopen',
  'remove',
  'wait',
  'ask',
  'decide',
  'items inspect',
  'items update',
  'items complete',
  'items reopen',
  'items delete',
  'conditions add',
]);

/**
 * The flags of a keyword or meaning search, by the list command that takes
 * them: `list` before #8815, `items list` since.
 */
const SEARCHES = new Map<string, readonly (readonly [string, Flag])[]>([
  [
    'list',
    [
      ['--search', 'search'],
      ['--similar', 'similar'],
    ],
  ],
  [
    'items list',
    [
      ['--query', 'search'],
      ['-q', 'search'],
      ['--similar', 'similar'],
    ],
  ],
]);

/** The nouns of the noun-verb grammar; each runs its list verb when no verb follows. */
const NOUNS = new Set(['items', 'conditions', 'repos']);

/**
 * The Bash calls of each transcript, main and subagent, in order: every call
 * that has its result, as agent-plugin apps/personal/skills/housekeeping/src/session.mjs toolCalls
 * walks them.
 */
function bashTranscripts(trajectory: Trajectory): BashCall[][] {
  return [trajectory, ...(trajectory.subagent_trajectories ?? [])].map(
    ({ steps }) => steps.flatMap(answeredBashCommands),
  );
}

/** The Bash commands of an agent step whose call has its result. */
function answeredBashCommands(step: Trajectory['steps'][number]): BashCall[] {
  if (step.source !== 'agent') return [];
  return (step.tool_calls ?? []).flatMap((call) => {
    const { command } = call.arguments;
    const result = step.observation?.results.find(
      ({ source_call_id }) => source_call_id === call.tool_call_id,
    );
    if (call.function_name !== 'Bash' || typeof command !== 'string') return [];
    if (!result) return [];
    if (!step.timestamp)
      throw new Error(
        `The agent step ${step.step_id} that ran ${call.tool_call_id} has no timestamp.`,
      );
    return [{ command, output: text(result.content), at: step.timestamp }];
  });
}

/** The text of a tool result: a string, or the text of its text parts. */
function text(content: ObservationResult['content']): string {
  if (typeof content === 'string') return content;
  return (content ?? [])
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n');
}

/**
 * The lookups among the Bash calls of one transcript, in order: a search is
 * paired with the first pick of an item id (`PICKS`) that runs after it and
 * before the next list, and the pair is shown when the
 * search's output printed that id. A pick in the search's own command line
 * was chosen before the agent saw the list, and its own output can print the
 * id, so it is no shown pick. A search no such call follows gives none.
 */
async function lookups(calls: readonly BashCall[]): Promise<Lookup[]> {
  const found: Lookup[] = [];
  let open: { readonly search: Search; readonly line: BashCall } | undefined;
  for (const call of await backlogCalls(calls)) {
    if (call.kind === 'search') open = call;
    else if (call.kind === 'list') open = undefined;
    else if (open) {
      const seen =
        open.line === call.line
          ? 'sameLine'
          : shows(open.line.output, call.id)
            ? 'shown'
            : 'unshown';
      found.push({
        ...open.search,
        id: call.id,
        seen,
        at: open.line.at,
      });
      open = undefined;
    }
  }
  return found;
}

/**
 * Whether a list's output printed the item where a list prints a result, in
 * one of the forms an agent saw it in. Matched anywhere, an id that a title,
 * a commit message or another command of the call names would count too.
 * - `#<id>` at a line start after `│`, spaces or tabs: the CLI's text output
 *   prints `│  #8394  title`, and an add or show card starts with `◇`;
 * - `"id":` and `<id>` with any whitespace between, anywhere: `--json` as the
 *   CLI indents it and as `jq -c` compacts it; an escaped `\"id\":` inside a
 *   JSON string does not match;
 * - `id=<id>` or `id: <id>` at a line start after spaces or tabs: the agent's
 *   own reformat of the JSON, and not prose such as `condition id: 77`;
 * - the id alone at a line start after spaces or tabs, then a space, tab,
 *   `,`, `:` or the line's end: jq's `.[].id`, `[.[].id]`, `@csv` or
 *   `"\(.id) \(.title)"`; a `-` after it does not match, so a line that starts
 *   with a date such as 2026-12-14 does not show #2026.
 * Each needs no digit after the id, so #83 is not #8394. A `cat -n` or
 * `wc -l` line in the same Bash call can still read as a line-start id.
 * Claude Code keeps only a preview of a long output in the transcript, and
 * the agent saw only that preview, so an id past it is not shown.
 */
function shows(output: string, id: number): boolean {
  return [
    new RegExp(`^[│ \\t]*#${id}(?!\\d)`, 'm'),
    new RegExp(`"id":\\s*${id}(?!\\d)`),
    new RegExp(`^[ \\t]*id(?:=|: )${id}(?!\\d)`, 'm'),
    new RegExp(`^[ \\t]*${id}(?=[ \\t,:]|$)`, 'm'),
  ].some((form) => form.test(output));
}

/** Every backlog call of the command lines, in the order they ran. */
async function backlogCalls(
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
 * command line.
 */
function backlogCall(
  { args }: ProgramCommand,
  line: BashCall,
): BacklogCall | undefined {
  const called = commandOf(args);
  if (!called) return undefined;
  const { name, rest } = called;
  const searches = SEARCHES.get(name);
  if (searches) {
    for (const [option, flag] of searches) {
      const query = flagValue(rest, option)?.trim();
      if (query) return { kind: 'search', search: { query, flag }, line };
    }
    // A search whose query holds a variable is a list call of unknown text.
    return { kind: 'list' };
  }
  const [target] = rest;
  if (PICKS.has(name) && target?.kind === 'known') {
    const id = target.value.replace(/^#/, '');
    if (/^\d+$/.test(id)) return { kind: 'pick', id: Number(id), line };
  }
  return undefined;
}

/**
 * The command an agent-backlog call ran and the words after it: the verb of
 * the grammar before #8815 (`list`, `show`), or the noun and verb of its
 * noun-verb grammar (`items list`), where a noun with no verb, or with an
 * option next, runs `<noun> list`. None when the command is not known.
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

function byteOrder(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
