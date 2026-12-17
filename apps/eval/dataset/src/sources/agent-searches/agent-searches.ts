import { hash } from 'node:crypto';
import { homedir } from 'node:os';

import {
  ClaudeCodeStore,
  SessionReadError,
  claudeCodeRoot,
} from '@deepagents/trajectory';
import { subDays } from 'date-fns';

import type { Item, Pair } from '../backlog.ts';
import { type Flag, type Search, backlogCalls } from './backlog-calls.ts';
import { type BashCall, bashTranscripts } from './bash-calls.ts';
import { shows } from './shown.ts';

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
    for await (const { query, flag, id, seen, ...context } of this.#lookups()) {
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

  async *#lookups(): AsyncGenerator<Lookup & SearchContext> {
    const store = new ClaudeCodeStore({
      root: claudeCodeRoot({ ...process.env, HOME: homedir() }),
    });
    const since = subDays(new Date(), this.#days);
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
            yield { ...lookup, session: id };
      } catch (error) {
        if (!(error instanceof SessionReadError)) throw error;
        unreadable += 1;
      }
    }
    if (unreadable > 0)
      console.warn(`${unreadable} transcripts could not be read`);
  }
}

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
 * The lookups among the Bash calls of one transcript, in order: a search is
 * paired with the first pick of an item id (a grammar's picks) that runs
 * after it and before the next list, and the pair is shown when the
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
      let seen: Lookup['seen'];
      if (open.line === call.line) seen = 'sameLine';
      else if (shows(open.line.output, call.id)) seen = 'shown';
      else seen = 'unshown';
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

function byteOrder(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
