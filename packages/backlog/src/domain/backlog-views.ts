import type {
  BacklogFilters,
  BacklogItem,
  GitRepository,
} from './backlog-item.ts';
import type { MaybePromise } from './backlog.ts';
import type {
  CheckedCondition,
  Condition,
  ConditionState,
  Readiness,
  ReadyEntry,
} from './condition.ts';
import type { ItemEvent } from './item-event.ts';
import type { SearchWarning } from './item-search.ts';

/**
 * An item with its readiness and its conditions, each in the state of its
 * stored check: a view runs no npm or Git check.
 */
export type EvaluatedItem = BacklogItem & {
  readiness: Readiness;
  conditions: Condition[];
};

/**
 * The repositories whose items a view reads: the registered repository of a
 * Git checkout (a read never registers it), a repository by name or ID, or
 * every repository.
 */
export type ViewScope =
  | { kind: 'checkout'; checkout: GitRepository }
  | { kind: 'repository'; selector: string }
  | { kind: 'all' };

/**
 * Which items of the scope a snapshot reads: the items of the filters, of
 * IDs, the best matches of words or of a text's meaning (best first), or the
 * items a session wrote.
 */
export type ItemSelection =
  | { kind: 'filters' }
  | { kind: 'ids'; ids: readonly number[] }
  | { kind: 'keywords'; words: string }
  | { kind: 'similar'; text: string; limit: number }
  | { kind: 'session'; session: string };

/** The items a snapshot reads; the scope gives the repository filter. */
export interface ItemQuery {
  scope: ViewScope;
  select: ItemSelection;
  filters: Omit<BacklogFilters, 'repositoryId'>;
}

/**
 * The checks of open items that are older than their window, or were never
 * run: the caller runs each where its checkout and npm are, and saves the
 * results with `saveChecks`.
 */
interface Evaluation {
  staleChecks: CheckedCondition[];
}

/** One item as of one read of the backlog. */
export interface ItemSnapshot extends Evaluation {
  item: EvaluatedItem;
}

/**
 * The items of a query as of one read of the backlog, or the checkout of the
 * scope when no repository is registered for it.
 */
export type ItemsSnapshot =
  | { scope: 'unregistered'; checkout: GitRepository }
  | (Evaluation & {
      scope: 'resolved';
      select: 'filters' | 'ids' | 'keywords';
      items: EvaluatedItem[];
    })
  | (Evaluation & {
      scope: 'resolved';
      select: 'similar';
      items: EvaluatedItem[];
      /** Why it found some or all items by words alone; undefined when none. */
      warning: SearchWarning | undefined;
    })
  | (Evaluation & {
      scope: 'resolved';
      select: 'session';
      /** Each item with the session's writes to it, oldest first. */
      items: (EvaluatedItem & { sessionEvents: ItemEvent[] })[];
    });

/** The result of an npm or Git check that the caller ran for a condition. */
export interface RanCheck {
  condition: CheckedCondition;
  result: { state: ConditionState; detail: string };
}

/**
 * What `ready` did: nothing when a check of the scope is stale, so the caller
 * runs those checks and calls again with them; else it marked the ready
 * items seen and answers the entries of `ready`.
 */
export type ReadyAnswer =
  | { kind: 'unregistered'; checkout: GitRepository }
  | { kind: 'checks-needed'; staleChecks: CheckedCondition[] }
  | { kind: 'marked'; items: ReadyEntry[] };

/**
 * The reads of the backlog that answer a command in one call: each reads the
 * items and their conditions in one transaction, on the database clock, so
 * a backlog on another machine answers each in one round trip.
 */
export interface BacklogViews {
  /** The item with the ID, of any status, with its conditions. */
  item(id: number): MaybePromise<ItemSnapshot>;
  snapshot(query: ItemQuery): MaybePromise<ItemsSnapshot>;
  /**
   * Saves the results in one transaction and answers the items of their
   * conditions, by ID, as of that transaction.
   */
  saveChecks(checks: readonly RanCheck[]): MaybePromise<EvaluatedItem[]>;
  /**
   * Saves the given checks, then, in the same transaction, answers the open
   * items of the scope that are ready or unknown, and records which ready
   * ones are newly ready, unless a check is still stale.
   */
  ready(
    scope: ViewScope,
    checks?: readonly RanCheck[],
  ): MaybePromise<ReadyAnswer>;
}
