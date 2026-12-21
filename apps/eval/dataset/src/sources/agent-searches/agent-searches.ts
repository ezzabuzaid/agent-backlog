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

/** A subagent's search names its main session. */
export type SearchContext = {
  readonly at: string;
  readonly session: string;
};

/** The context is the earliest search that showed the item. */
export type SearchPair = Pair & SearchContext & { readonly flag: Flag };

/**
 * A pick of an item the search did not print tells nothing of the query, as a
 * click log counts only a click on a shown result.
 */
export class AgentSearches {
  readonly #days: number;

  constructor(days: number) {
    this.#days = days;
  }

  /**
   * The query ids that give no pair are kept by reason, so a split built
   * before can tell them from ids no transcript rebuilds any more.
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
      // Stable across builds, so a judgment keeps its query.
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
      // Transcripts come in no fixed order; sorted, the same searches write the same bytes.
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
    // The listing's id is the CLAUDE_CODE_SESSION_ID agent-backlog records; a subagent's Bash runs with its main session's.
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

type Lookup = Search & {
  readonly id: number;
  readonly seen: 'shown' | 'unshown' | 'sameLine';
  readonly at: string;
};

/**
 * A pick in the search's own command line was chosen before the agent saw the
 * list, and its output can print the id, so it is no shown pick.
 */
async function lookups(calls: readonly BashCall[]): Promise<Lookup[]> {
  const found: Lookup[] = [];
  let open: { readonly search: Search; readonly line: BashCall } | undefined;
  for (const call of await backlogCalls(calls)) {
    if (call.kind === 'search') open = call;
    else if (call.kind === 'list') open = undefined;
    else if (call.kind === 'pick' && open) {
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
